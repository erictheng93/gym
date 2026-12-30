import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { hash } from '@node-rs/argon2';
import { and, eq, isNull, ne, or } from 'drizzle-orm';
import { resignDateError } from '../../routes/employees.js';
import { nextEmployeeCode } from '../../services/employee-code.js';
import { contactPhoneSchema } from '../../services/member-phone.js';
import { addMonths, isIsoDate } from '../../utils/report-dates.js';
import { branches, employeeBranches, employees, EMPLOYMENT_TYPE, jobTitles, STAFF_ROLES, users } from '../index.js';
import { type BranchLink, busiest, emailSchema, identify, lessonsBy, oldBranches, refuseDuplicates } from './common.js';
import { insertRows } from './insert.js';
import { taipeiDate } from './source.js';
import type { Importer, ImportContext } from './types.js';

type OldBranch = { id: string; name: string; address: string | null; createdAt: string };
// The password and the Google columns are deliberately not read.
type OldUser = { id: string; name: string | null; email: string | null; role: string; createdAt: string; isActive: boolean; phoneNumber: string | null;
  title: string | null; bio: string | null; certifications: string | null; specialties: string | null; avatarUrl: string | null };

const DOCTOR_TITLE = 'DOCTOR';

async function importBranches(ctx: ImportContext) {
  const rows = await ctx.source.rows<OldBranch>('Branch', ['id', 'name', 'address', 'createdAt']);
  const current = await ctx.tx.select({ id: branches.id, code: branches.code, name: branches.name }).from(branches)
    .where(and(eq(branches.tenantId, ctx.tenantId), or(isNull(branches.status), ne(branches.status, 'archived'))));
  const find = (text: string) => {
    const matches = current.filter(branch => branch.code === text || branch.name.trim() === text);
    return matches.length === 1 ? matches[0] : undefined;
  };
  const confirmed = ctx.review.sheet('branches.csv', ['name', 'address', 'suggested_branch', 'confirmed_branch'], rows.map(({ id, name, address }) =>
    ({ table: 'Branch', key: id, cells: { name, address: address ?? '', suggested_branch: find(name.trim())?.code ?? '' } })));

  const codes = new Set(current.map(branch => branch.code));
  const created: { table: string; key: string; values: typeof branches.$inferInsert }[] = [];
  const mapped = new Map<string, string>();
  for (const { id, name, address } of rows) {
    ctx.at('Branch', id);
    const answer = confirmed('Branch', id, 'branch');
    const bad = (why: string) => ctx.refuse(`branches.csv Branch:${id} confirmed_branch：${why}`);
    if (!answer) bad('未填寫');
    else if (answer.toUpperCase() === 'NEW') {
      let code: string;
      do code = name.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10) + '-' + randomInt(36 ** 4).toString(36).padStart(4, '0').toUpperCase(); while (codes.has(code));
      codes.add(code);
      const branchId = randomUUID();
      created.push({ table: 'Branch', key: id, values: { id: branchId, tenantId: ctx.tenantId, name: name.trim(), address, code, type: 'BRANCH' } });
      mapped.set(id, branchId);
    } else {
      const branch = find(answer);
      if (branch) mapped.set(id, branch.id); else bad('找不到唯一的現有分店');
    }
  }
  await insertRows(ctx, branches, created);
  for (const target of new Set(mapped.values())) {
    const sources = [...mapped].filter(([, id]) => id === target).map(([id]) => 'Branch:' + id);
    if (sources.length > 1) ctx.refuse('branches.csv 多間舊分店指定為同一間：' + sources.join('、'));
  }
  for (const { id, ...data } of rows) {
    const targetId = mapped.get(id);
    ctx.record({ table: 'Branch', key: id, data, ...(targetId ? { disposition: 'IMPORTED', targetTable: 'branches', targetId } : { disposition: 'REVIEW' }) });
  }
}

/** YYYY-MM-DD, also as Excel rewrites it (2025/4/1). */
function sheetDate(text: string) {
  const [, year, month, day] = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(text) ?? [];
  const date = year && `${year}-${month!.padStart(2, '0')}-${day!.padStart(2, '0')}`;
  return date && isIsoDate(date) ? date : undefined;
}

async function existingStaff(ctx: ImportContext) {
  const staff = await ctx.tx.select({ id: employees.id, userId: employees.userId, code: employees.employeeCode, name: employees.fullName, email: employees.email, phone: employees.phone, branchId: employees.branchId })
    .from(employees).where(eq(employees.tenantId, ctx.tenantId));
  const accounts = await ctx.tx.select({ id: users.id, email: users.email, employeeId: users.employeeId }).from(users).where(eq(users.tenantId, ctx.tenantId));
  const people = staff.map(person => ({ ...person, phone: contactPhoneSchema.safeParse(person.phone).data ?? null,
    emails: [person.email, ...accounts.filter(a => a.employeeId === person.id || a.id === person.userId).map(a => a.email)] }));
  const placed = new Set(people.flatMap(person => person.emails));
  return { people, looseEmails: new Set(accounts.filter(a => !placed.has(a.email)).map(a => a.email.toLowerCase())) };
}

async function doctorTitle(ctx: ImportContext, titles: (typeof jobTitles.$inferSelect)[]) {
  const existing = titles.filter(title => title.code === DOCTOR_TITLE);
  // permissionsConfig is module -> action -> boolean.
  if (existing.some(title => JSON.stringify(title.permissionsConfig ?? {}).includes('true'))) ctx.refuse('現有的 DOCTOR 職稱帶有權限，請先移除其權限');
  if (existing[0]) return existing[0].id;
  const [created] = await ctx.tx.insert(jobTitles).values({ name: '醫師', code: DOCTOR_TITLE, permissionsConfig: {}, tenantId: ctx.tenantId }).returning({ id: jobTitles.id });
  return created!.id;
}

async function importStaff(ctx: ImportContext) {
  const { tenantId, refuse } = ctx;
  const old = await oldBranches(ctx);
  const rows = (await ctx.source.rows<OldUser>('User', ['id', 'name', 'email', 'role', 'createdAt', 'isActive', 'phoneNumber', 'title', 'bio', 'certifications', 'specialties', 'avatarUrl']))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const links = await ctx.source.rows<BranchLink>('_BranchToUser', ['A', 'B']);
  const lessons = await lessonsBy(ctx, 'coachId', addMonths(ctx.cutover, -3));
  const titles = await ctx.tx.select().from(jobTitles).where(eq(jobTitles.tenantId, tenantId));
  const emails = new Map(rows.map(row => [row.id, row.email?.trim() ? emailSchema.safeParse(row.email).data ?? null : null]));
  const { people: existing, looseEmails } = await existingStaff(ctx);
  const identities = identify(ctx, 'User', rows.map(row => ({ key: row.id, name: row.name ?? '', email: emails.get(row.id)!, phone: contactPhoneSchema.safeParse(row.phoneNumber).data ?? null })), existing);
  const duplicated = refuseDuplicates(ctx, 'User', rows.map(row => ({ key: row.id, value: emails.get(row.id)! })), 'Email');

  const suggestions = new Map(rows.map(row => {
    const taught = lessons.get(row.id) ?? [];
    const main = busiest(taught, 'recent') ?? (taught.some(l => l.branch && l.recent) ? undefined : busiest(taught, 'total'));
    return [row.id, { main, teachable: taught.filter(l => l.branch && l.recent).map(l => l.branch).sort(), last: taught.map(l => l.last).sort().at(-1) }];
  }));
  const confirmed = ctx.review.sheet('staff.csv', ['name', 'email', 'old_role', 'active', 'old_branches', 'suggested_main_branch', 'confirmed_main_branch',
    'suggested_teachable_branches', 'confirmed_teachable_branches', 'suggested_job_title', 'confirmed_job_title', 'suggested_role', 'confirmed_role',
    'confirmed_employment_type', 'suggested_hire_date', 'confirmed_hire_date', 'suggested_resign_date', 'confirmed_resign_date'], rows.map(row => {
    const { main, teachable, last } = suggestions.get(row.id)!;
    // An administrator gets no suggestion: nobody may become one by default.
    const [title, role] = row.role === 'COACH' ? ['COACH', 'coach'] : row.role === 'DOCTOR' ? [DOCTOR_TITLE, 'staff'] : ['', ''];
    return { table: 'User', key: row.id, cells: { name: row.name ?? '', email: row.email ?? '', old_role: row.role, active: row.isActive ? 'YES' : 'NO',
      old_branches: old.names(links.filter(link => link.B === row.id).map(link => link.A)),
      suggested_main_branch: main ? old.names([main]) : '', suggested_teachable_branches: old.names(teachable), suggested_job_title: title!, suggested_role: role!,
      suggested_hire_date: taipeiDate(row.createdAt), suggested_resign_date: !row.isActive && last ? taipeiDate(last) : '' } };
  }));

  const firstCode = Number((await nextEmployeeCode(ctx.tx, tenantId)).slice(1));
  const newUsers: { table: string; key: string; values: typeof users.$inferInsert }[] = [];
  const newEmployees: { table: string; key: string; values: typeof employees.$inferInsert }[] = [];
  const people = new Map<string, { employeeId: string; mainBranchId: string }>();
  const teachable = new Map<string, string[]>();
  const unanswered: string[] = [], badEmails: string[] = [], withoutAccount: string[] = [], longPhones: string[] = [];
  let doctorTitleId: string | undefined;

  for (const row of rows) {
    ctx.at('User', row.id);
    const key = 'User:' + row.id;
    const identity = identities.get(row.id)!;
    let valid = true;
    const reject = (reason: string) => { valid = false; refuse(reason); };
    const bad = (column: string, why: string) => reject(`staff.csv ${key} confirmed_${column}：${why}`);
    const answer = (column: string) => confirmed('User', row.id, column);
    const need = (column: string) => { const text = answer(column); if (!text) bad(column, '未填寫'); return text; };

    const teaches = old.split(answer('teachable_branches')).map(old.find);
    if (teaches.includes(undefined)) bad('teachable_branches', '沒有這間舊分店');
    teachable.set(row.id, teaches.filter(id => id !== undefined));
    if (!teaches.length && suggestions.get(row.id)!.teachable.length) unanswered.push(key);
    if (identity.state === 'same') {
      const person = existing.find(p => p.id === identity.id)!;
      people.set(row.id, { employeeId: person.id, mainBranchId: person.branchId });
      continue;
    }
    if (identity.state === 'undecided') continue;
    if (identity.state === 'different') { refuse(`existing.csv ${key} confirmed_person：不是同一人，請先改掉重複的 Email 或電話`); continue; }

    const email = emails.get(row.id)!;
    const fullName = row.name?.trim() ?? '';
    if (!fullName || fullName.length > 100) reject(`${key} 沒有姓名或姓名過長`);
    if (email && looseEmails.has(email)) reject(`${key} 的 Email 屬於一個沒有員工資料的現有帳號，請先在後台為它建立員工`);
    if (duplicated.has(row.id)) valid = false;
    if (!email) (row.email?.trim() ? badEmails : withoutAccount).push(key);

    const mainText = need('main_branch');
    const main = old.find(mainText);
    if (mainText && !main) bad('main_branch', '沒有這間舊分店');

    const doctor = row.role === 'DOCTOR';
    const titleText = doctor ? answer('job_title') : need('job_title');
    let jobTitleId: string | undefined;
    if (doctor) {
      if (titleText && titleText !== DOCTOR_TITLE) bad('job_title', '醫師固定為 DOCTOR');
      jobTitleId = doctorTitleId ??= await doctorTitle(ctx, titles);
    } else if (titleText) {
      const matches = titles.filter(title => title.code === titleText || title.name === titleText);
      if (matches.length === 1) jobTitleId = matches[0]!.id; else bad('job_title', '找不到唯一的職稱');
    }
    // Only an account has a role.
    const roleText = doctor || !email ? answer('role') : need('role');
    const role = doctor ? 'staff' : STAFF_ROLES.find(value => value === roleText);
    if (doctor && roleText && roleText !== role) bad('role', '醫師固定為 staff');
    else if (roleText && !role) bad('role', '不是可用的角色');

    const typeText = need('employment_type');
    const employmentType = EMPLOYMENT_TYPE.find(value => value === typeText.toUpperCase());
    if (typeText && !employmentType) bad('employment_type', '不是可用的僱用類型');
    const hireText = need('hire_date'), hireDate = sheetDate(hireText);
    if (hireText && !hireDate) bad('hire_date', '不是有效日期');
    const resignText = row.isActive ? answer('resign_date') : need('resign_date'), resignDate = sheetDate(resignText);
    if (row.isActive && resignText) bad('resign_date', '在職人員不可填寫');
    else if (resignText && !resignDate) bad('resign_date', '不是有效日期');
    else if (resignDate) {
      const error = resignDateError(resignDate, hireDate);
      if (error) bad('resign_date', error);
    }

    const mainBranchId = main && ctx.target('Branch', main);
    if (!valid || !mainBranchId || !jobTitleId || !employmentType || !hireDate) continue;
    const employeeId = randomUUID(), userId = email ? randomUUID() : null;
    let phone = row.phoneNumber?.trim() || null;
    if (phone && phone.length > 50) { longPhones.push(key); phone = null; }
    people.set(row.id, { employeeId, mainBranchId });
    if (userId) {
      newUsers.push({ table: 'User', key: row.id, values: { id: userId, email: email!, tenantId, employeeId, role: role!, isActive: row.isActive && !doctor,
        // Nobody knows this password: an administrator has to set one before the account can be used.
        passwordHash: await hash(randomBytes(32).toString('base64url'), { memoryCost: 19456, timeCost: 2, outputLen: 32, parallelism: 1 }) } });
    }
    newEmployees.push({ table: 'User', key: row.id, values: { id: employeeId, userId, tenantId, branchId: mainBranchId, jobTitleId, fullName, email, phone,
      employeeCode: 'E' + String(firstCode + newEmployees.length).padStart(5, '0'), status: row.isActive ? 'ACTIVE' : 'RESIGNED', employmentType, hireDate, resignDate: resignDate ?? null } });
  }
  await insertRows(ctx, users, newUsers);
  await insertRows(ctx, employees, newEmployees);
  for (const { id, ...data } of rows) {
    const targetId = people.get(id)?.employeeId;
    ctx.record({ table: 'User', key: id, data, ...(targetId ? { disposition: 'IMPORTED', targetTable: 'employees', targetId } : { disposition: 'REVIEW' }) });
  }
  ctx.note('Email 格式不符，只建立員工、不建立帳號', badEmails);
  ctx.note('沒有 Email，只建立員工、不建立帳號', withoutAccount);
  ctx.note('電話過長，未匯入', longPhones);
  ctx.note('有建議的可授課分店但沒有填寫，視為只在主店授課', unanswered);

  // (employee, branch) pairs; someone the gym already has may own some of them.
  const owned = await ctx.tx.select().from(employeeBranches).where(eq(employeeBranches.tenantId, tenantId));
  const memberships = new Map(owned.map(row => [row.employeeId + row.otherBranchId, row.id]));
  const cannotTeach = new Set(owned.filter(row => !row.canTeach).map(row => row.id));
  const added: { table: string; key: string; values: typeof employeeBranches.$inferInsert }[] = [];
  const join = (table: string, key: string, userKey: string, oldBranch: string) => {
    const person = people.get(userKey), branchId = ctx.target('Branch', oldBranch);
    if (!person || !branchId || person.mainBranchId === branchId) return person && branchId ? { targetTable: 'employees', targetId: person.employeeId } : undefined;
    const pair = person.employeeId + branchId;
    let targetId = memberships.get(pair);
    if (!targetId) {
      memberships.set(pair, targetId = randomUUID());
      added.push({ table, key, values: { id: targetId, tenantId, employeeId: person.employeeId, otherBranchId: branchId, canTeach: teachable.get(userKey)!.includes(oldBranch) } });
    }
    return { targetTable: 'employee_branches', targetId };
  };
  for (const { A, B } of links) {
    const key = A + '|' + B;
    const target = join('_BranchToUser', key, B, A);
    ctx.record({ table: '_BranchToUser', key, data: { branchId: A, userId: B }, ...(target ? { disposition: 'IMPORTED', ...target } : { disposition: 'REVIEW' }) });
  }
  const listed = new Set(links.map(({ A, B }) => A + '|' + B));
  const extra = new Set<string>(), unchanged = new Set<string>();
  for (const [userKey, oldIds] of teachable) for (const oldBranch of oldIds) {
    const target = join('User', userKey, userKey, oldBranch);
    if (target && cannotTeach.has(target.targetId)) unchanged.add('User:' + userKey);
    else if (!listed.has(oldBranch + '|' + userKey) && target?.targetTable === 'employee_branches') extra.add('User:' + userKey);
  }
  ctx.note('現有人員已隸屬但不可授課的分店維持原設定，請在後台修改', [...unchanged]);
  ctx.note('新增了舊名單沒有的可授課分店', [...extra]);
  await insertRows(ctx, employeeBranches, added);
}

export const people: Importer = {
  tables: ['Branch', 'User', '_BranchToUser'],
  targets: ['branches', 'job_titles', 'users', 'employees', 'employee_branches'],
  async run(ctx) {
    await importBranches(ctx);
    await importStaff(ctx);
  },
};
