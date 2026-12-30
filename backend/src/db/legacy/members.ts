import { randomUUID } from 'node:crypto';
import { and, eq, isNull } from 'drizzle-orm';
import { nextMemberCode } from '../../services/member-code.js';
import { idNumberSchema } from '../../services/member-id-number.js';
import { contactPhoneSchema, normalizeMemberPhone } from '../../services/member-phone.js';
import { encryptField } from '../../services/personal-data.js';
import { isIsoDate } from '../../utils/report-dates.js';
import { coachMemberAssignments, employees, memberBranches, members as memberTable } from '../index.js';
import { type BranchLink, busiest, emailSchema, identify, lessonsBy, oldBranches, refuseDuplicates } from './common.js';
import { insertRows } from './insert.js';
import { datePart, taipeiDate, utc } from './source.js';
import type { Importer, ImportContext } from './types.js';

// The password, chief complaint and doctor are deliberately not read; the last two are only counted.
type OldCustomer = { id: string; name: string; age: number; gender: string; phoneNumber: string; remainingSessions: number; totalSessions: number; totalPrice: number;
  createdAt: string; coachId: string | null; dateOfBirth: string | null; emergencyContact: string | null; emergencyPhone: string | null; address: string | null; nationalId: string | null; email: string | null };

const GENDERS = new Map<string, 'MALE' | 'FEMALE' | 'OTHER'>([['male', 'MALE'], ['m', 'MALE'], ['男', 'MALE'], ['男性', 'MALE'],
  ['female', 'FEMALE'], ['f', 'FEMALE'], ['女', 'FEMALE'], ['女性', 'FEMALE'], ['other', 'OTHER'], ['其他', 'OTHER']]);
/** Numbers people type to get past a required field. */
const PLACEHOLDER = /^(?:09)?(\d)\1+$|^(?:0?123456789?0?|0912345678|0987654321)$/;
const LATEST_LIKELY_BIRTHDAY = '2021-01-01';

type Phone = { phone: string; issue?: 'SHARED' | 'INVALID' | 'PLACEHOLDER' };

function classifyPhones(rows: OldCustomer[]) {
  const phones = new Map<string, Phone>();
  const holders = new Map<string, string[]>();
  for (const { id, phoneNumber } of rows) {
    if (!phoneNumber.trim()) { phones.set(id, { phone: '' }); continue; }
    const phone = normalizeMemberPhone(phoneNumber);
    const issue = PLACEHOLDER.test(phone) ? 'PLACEHOLDER' : contactPhoneSchema.safeParse(phoneNumber).success ? undefined : 'INVALID';
    phones.set(id, { phone, issue });
    if (!issue) holders.set(phone, [...holders.get(phone) ?? [], id]);
  }
  const shared = [...holders].filter(([, ids]) => ids.length > 1);
  for (const [phone, ids] of shared) for (const id of ids) phones.set(id, { phone, issue: 'SHARED' });
  return { phones, shared };
}

/** The number each customer ends up with; '' for everyone who may not keep theirs. */
function settlePhones(ctx: ImportContext, rows: OldCustomer[], { phones, shared }: ReturnType<typeof classifyPhones>, branchNames: (id: string) => string) {
  const order = { SHARED: 0, INVALID: 1, PLACEHOLDER: 2 };
  const listed = rows.flatMap(row => { const { phone, issue } = phones.get(row.id)!; return issue ? [{ row, phone, issue }] : []; })
    .sort((a, b) => order[a.issue] - order[b.issue] || a.phone.localeCompare(b.phone));
  const confirmed = ctx.review.sheet('phones.csv', ['name', 'phone', 'issue', 'phone_group', 'branches', 'confirmed_keep'], listed.map(({ row, phone, issue }) =>
    ({ table: 'Customer', key: row.id, cells: { name: row.name, phone: row.phoneNumber, issue, phone_group: issue === 'SHARED' ? phone : '', branches: branchNames(row.id) } })));
  const keeps = (id: string) => confirmed('Customer', id, 'keep').toUpperCase() === 'YES';
  for (const { row, issue } of listed) {
    const answer = confirmed('Customer', row.id, 'keep').toUpperCase();
    const bad = (why: string) => ctx.refuse(`phones.csv Customer:${row.id} confirmed_keep：${why}`);
    if (!['', 'YES', 'NO'].includes(answer)) bad('只能填 YES 或 NO');
    else if (answer === 'YES' && issue !== 'SHARED') bad('這個號碼不能保留');
  }
  const unresolved: string[] = [], settled = new Map([...phones].map(([id, { phone, issue }]) => [id, issue ? '' : phone]));
  for (const [phone, ids] of shared) {
    const keepers = ids.filter(keeps);
    if (keepers.length > 1) ctx.refuse('phones.csv 同一號碼有多人填 YES：' + keepers.map(id => 'Customer:' + id).join('、'));
    else if (keepers[0]) settled.set(keepers[0], phone);
    else unresolved.push(...ids.map(id => 'Customer:' + id));
  }
  ctx.note('共用電話沒有指定保留者，整組留空', unresolved);
  ctx.note('電話格式不符或疑似佔位，已留空', listed.filter(({ issue }) => issue !== 'SHARED').map(({ row }) => 'Customer:' + row.id));
  return settled;
}

async function countMedical({ source: { sql }, note }: ImportContext) {
  const [row] = await sql<{ complaints: number; doctors: number; replies: number }[]>`
    select (select count(*)::int from "Customer" where btrim("chiefComplaint") <> '') as complaints,
      (select count(*)::int from "Customer" where "doctorId" is not null) as doctors,
      (select count(*)::int from "SessionNote" where btrim("doctorComment") <> '') as replies`;
  note(`主訴 ${row!.complaints} 筆、醫師指派 ${row!.doctors} 筆、醫師回覆 ${row!.replies} 筆，都沒有匯入`);
}

async function importCoaches(ctx: ImportContext, rows: OldCustomer[], people: Map<string, { memberId: string }>) {
  const { tx, tenantId } = ctx;
  const staff = new Map((await tx.select({ id: employees.id, status: employees.status, resignDate: employees.resignDate }).from(employees).where(eq(employees.tenantId, tenantId))).map(e => [e.id, e]));
  // Only members the gym already had can own any of these.
  const current = await tx.select({ coachId: coachMemberAssignments.coachId, memberId: coachMemberAssignments.memberId }).from(coachMemberAssignments).where(eq(coachMemberAssignments.tenantId, tenantId));
  const assigned = new Set(current.map(a => a.coachId + a.memberId));
  const withPrimary = new Set((await tx.select({ memberId: coachMemberAssignments.memberId }).from(coachMemberAssignments)
    .where(and(eq(coachMemberAssignments.tenantId, tenantId), eq(coachMemberAssignments.role, 'PRIMARY'), isNull(coachMemberAssignments.unassignedAt)))).map(a => a.memberId));
  const added: { table: string; key: string; values: typeof coachMemberAssignments.$inferInsert }[] = [];
  const skipped: string[] = [];
  for (const row of rows) {
    const memberId = people.get(row.id)?.memberId, coach = row.coachId && staff.get(ctx.target('User', row.coachId) ?? '');
    if (!memberId || !coach || assigned.has(coach.id + memberId)) continue;
    const assignedAt = utc(row.createdAt);
    // An open relation with someone who left would block assigning a new coach.
    const left = coach.status !== 'RESIGNED' ? null : coach.resignDate ? new Date(coach.resignDate + 'T00:00:00+08:00') : new Date();
    if (!left && withPrimary.has(memberId)) { skipped.push('Customer:' + row.id); continue; }
    added.push({ table: 'Customer', key: row.id, values: { coachId: coach.id, memberId, role: 'PRIMARY', tenantId, assignedAt, unassignedAt: left && left < assignedAt ? assignedAt : left } });
  }
  await insertRows(ctx, coachMemberAssignments, added);
  ctx.note('現有會員已有主要教練，未加入舊系統的教練', skipped);
}

async function run(ctx: ImportContext) {
  const { tx, tenantId, refuse } = ctx;
  const old = await oldBranches(ctx);
  const rows = (await ctx.source.rows<OldCustomer>('Customer', ['id', 'name', 'age', 'gender', 'phoneNumber', 'remainingSessions', 'totalSessions', 'totalPrice', 'createdAt', 'coachId',
    'dateOfBirth', 'emergencyContact', 'emergencyPhone', 'address', 'nationalId', 'email'])).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const links = await ctx.source.rows<BranchLink>('_BranchToCustomer', ['A', 'B']);
  const branchesOf = new Map<string, string[]>();
  for (const { A, B } of links) branchesOf.set(B, [...branchesOf.get(B) ?? [], A]);
  await countMedical(ctx);

  const existing = await tx.select({ id: memberTable.id, code: memberTable.memberCode, name: memberTable.fullName, email: memberTable.email, phone: memberTable.normalizedPhone, branchId: memberTable.branchId })
    .from(memberTable).where(eq(memberTable.tenantId, tenantId));
  const emails = new Map(rows.map(row => [row.id, row.email?.trim() ? emailSchema.safeParse(row.email).data ?? null : null]));
  const classified = classifyPhones(rows);
  const usable = (id: string) => { const { phone, issue } = classified.phones.get(id)!; return !issue || issue === 'SHARED' ? phone || null : null; };
  const identities = identify(ctx, 'Customer', rows.map(row => ({ key: row.id, name: row.name, email: emails.get(row.id)!, phone: usable(row.id) })), existing.map(person => ({ ...person, emails: [person.email] })));
  const settled = settlePhones(ctx, rows, classified, id => old.names(branchesOf.get(id) ?? []));
  const duplicated = refuseDuplicates(ctx, 'Customer', rows.map(row => ({ key: row.id, value: emails.get(row.id)! })), 'Email');

  const lessons = await lessonsBy(ctx, 'customerId', ctx.cutover);
  const undecided = rows.filter(row => identities.get(row.id)!.state !== 'same' && branchesOf.get(row.id)?.length !== 1);
  const confirmed = ctx.review.sheet('member-branches.csv', ['name', 'old_branches', 'suggested_main_branch', 'confirmed_main_branch'], undecided.map(row => {
    const main = busiest(lessons.get(row.id) ?? [], 'total');
    return { table: 'Customer', key: row.id, cells: { name: row.name, old_branches: old.names(branchesOf.get(row.id) ?? []), suggested_main_branch: main ? old.names([main]) : '' } };
  }));
  ctx.review.sheet('birthdays.csv', ['name', 'birthday'], rows.filter(row => row.dateOfBirth && datePart(row.dateOfBirth) > LATEST_LIKELY_BIRTHDAY)
    .map(row => ({ table: 'Customer', key: row.id, cells: { name: row.name, birthday: datePart(row.dateOfBirth!) } })));

  const takenEmails = new Set(existing.map(person => person.email?.trim().toLowerCase()).filter(Boolean));
  const takenPhones = new Set(existing.map(person => person.phone).filter(Boolean));
  const problems = new Map<string, string[]>();
  const flag = (what: string, key: string) => problems.set(what, [...problems.get(what) ?? [], key]);
  const firstCode = Number((await nextMemberCode(tx)).slice(1));
  const created: { table: string; key: string; values: typeof memberTable.$inferInsert }[] = [];
  const people = new Map<string, { memberId: string; mainBranchId: string }>();

  for (const row of rows) {
    ctx.at('Customer', row.id);
    const key = 'Customer:' + row.id;
    const identity = identities.get(row.id)!;
    if (identity.state === 'same') {
      people.set(row.id, { memberId: identity.id, mainBranchId: existing.find(person => person.id === identity.id)!.branchId });
      continue;
    }
    if (identity.state === 'undecided') continue;
    let valid = !duplicated.has(row.id);
    const reject = (reason: string) => { valid = false; refuse(reason); };
    const email = emails.get(row.id)!, phone = settled.get(row.id)!;
    // Someone else's number may stay with its member; only keeping it here as well is impossible.
    if (takenEmails.has(email ?? '') || takenPhones.has(phone)) reject(`existing.csv ${key} confirmed_person：不是同一人，請先改掉重複的 Email 或電話`);
    const fullName = row.name.trim();
    if (!fullName || fullName.length > 100) reject(`${key} 沒有姓名或姓名過長`);
    const [only, ...more] = branchesOf.get(row.id) ?? [];
    let main: string | undefined = only;
    if (!only || more.length) {
      const text = confirmed('Customer', row.id, 'main_branch');
      main = old.find(text);
      if (!main) reject(`member-branches.csv ${key} confirmed_main_branch：${text ? '沒有這間舊分店' : '未填寫'}`);
    }
    const mainBranchId = main && ctx.target('Branch', main);
    if (!valid || !mainBranchId) continue;

    const id = randomUUID();
    const idNumber = idNumberSchema.safeParse(row.nationalId);
    if (!idNumber.success) flag('身分證號格式不符，未匯入', key);
    if (row.email?.trim() && !email) flag('Email 格式不符，未匯入', key);
    const gender = GENDERS.get(row.gender.trim().toLowerCase()) ?? null;
    if (row.gender.trim() && !gender) flag('性別無法判斷，未匯入', key);
    const birthday = row.dateOfBirth && datePart(row.dateOfBirth);
    if (birthday && !isIsoDate(birthday)) flag('生日不是有效日期，未匯入', key);
    const fit = (text: string | null, max: number, what: string) => {
      const value = text?.trim() || null;
      if (!value || value.length <= max) return value;
      flag(what + '過長，未匯入', key);
      return null;
    };
    people.set(row.id, { memberId: id, mainBranchId });
    created.push({ table: 'Customer', key: row.id, values: { id, tenantId, branchId: mainBranchId, memberCode: 'M' + String(firstCode + created.length).padStart(6, '0'),
      fullName, phone, email, gender, birthday: birthday && isIsoDate(birthday) ? birthday : null, address: row.address?.trim() || null,
      idNumber: idNumber.data ? encryptField('members.id_number:' + id, idNumber.data) : null,
      emergencyContact: fit(row.emergencyContact, 100, '緊急聯絡人'),
      emergencyPhone: contactPhoneSchema.safeParse(row.emergencyPhone).data ?? fit(row.emergencyPhone, 50, '緊急聯絡電話'),
      joinDate: taipeiDate(row.createdAt),
      // Decided from the contracts, once those are in (C07).
      status: 'INACTIVE' } });
  }
  await insertRows(ctx, memberTable, created);
  // The ID number stays out of the trace as well.
  for (const { id, nationalId: _nationalId, ...data } of rows) {
    const targetId = people.get(id)?.memberId;
    ctx.record({ table: 'Customer', key: id, data, ...(targetId ? { disposition: 'IMPORTED', targetTable: 'members', targetId } : { disposition: 'REVIEW' }) });
  }
  for (const [what, keys] of problems) ctx.note(what, keys);

  const memberships = new Map((await tx.select().from(memberBranches).where(eq(memberBranches.tenantId, tenantId))).map(row => [row.memberId + row.otherBranchId, row.id]));
  const added: { table: string; key: string; values: typeof memberBranches.$inferInsert }[] = [];
  for (const { A, B } of links) {
    const key = A + '|' + B, data = { branchId: A, customerId: B };
    const person = people.get(B), branchId = ctx.target('Branch', A);
    if (!person || !branchId) ctx.record({ table: '_BranchToCustomer', key, data, disposition: 'REVIEW' });
    else if (person.mainBranchId === branchId) ctx.record({ table: '_BranchToCustomer', key, data, disposition: 'IMPORTED', targetTable: 'members', targetId: person.memberId });
    else {
      let targetId = memberships.get(person.memberId + branchId);
      if (!targetId) {
        memberships.set(person.memberId + branchId, targetId = randomUUID());
        added.push({ table: '_BranchToCustomer', key, values: { id: targetId, tenantId, memberId: person.memberId, otherBranchId: branchId } });
      }
      ctx.record({ table: '_BranchToCustomer', key, data, disposition: 'IMPORTED', targetTable: 'member_branches', targetId });
    }
  }
  await insertRows(ctx, memberBranches, added);
  await importCoaches(ctx, rows, people);
}

export const members: Importer = {
  tables: ['Customer', '_BranchToCustomer'],
  targets: ['members', 'member_branches', 'coach_member_assignments'],
  run,
};
