import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { and, eq, isNull } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { branches, coachMemberAssignments, db, employees, jobTitles, legacyRecords, memberBranches, memberCredentials, members } from '../src/db/index.js';
import { formatReport, importLegacy } from '../src/db/legacy/run.js';
import { nextMemberCode } from '../src/services/member-code.js';
import { decryptField } from '../src/services/personal-data.js';
import { authRequest, cleanupTestFixtures, createTestFixtures, getAuthToken, TEST_BRANCH_ID, TEST_JOB_TITLE_ID, TEST_MEMBER_ID, TEST_TENANT_ID as tenantId } from './helpers.js';
import { whileUncommitted } from './blocked-by.js';
import { createLegacySource, fillSheet, sheetRows, type LegacySourceFixture } from './legacy-source-fixture.js';

let source: LegacySourceFixture, reviewDir: string;
beforeAll(async () => { source = await createLegacySource(); });
beforeEach(async () => {
  await cleanupTestFixtures();
  await createTestFixtures();
  await db.insert(jobTitles).values({ name: '教練', code: 'COACH', tenantId });
  await db.insert(branches).values([{ name: '虛構二店', code: 'S2', tenantId }, { name: '虛構三店', code: 'S3', tenantId }]);
  await source.clear();
  reviewDir = await mkdtemp(join(tmpdir(), 'legacy-'));
  await source.insert('Branch', { id: 'b1', name: 'Test Branch' }, { id: 'b2', name: '虛構二店' }, { id: 'b3', name: '虛構三店' });
});
afterAll(async () => { await source.drop(); await cleanupTestFixtures(); });

const run = (commit = false) => importLegacy({ sourceUrl: source.url, tenantId, sourceSystem: 'old', cutover: '2027-01-01', commit, reviewDir });
let nextPhone = 911000100;
/** A customer of the given branches. Phones are distinct unless given. */
async function customer(id: string, branchIds: string[], values: Record<string, unknown> = {}) {
  await source.insert('Customer', { id, name: '虛構學員' + id, phoneNumber: '0' + nextPhone++, createdAt: '2025-03-31 17:00:00', ...values });
  for (const branch of branchIds) await source.insert('_BranchToCustomer', { A: branch, B: id });
}
const fillBranches = () => fillSheet(reviewDir, 'branches.csv', { 'Branch:b1': { confirmed_branch: 'TST001' }, 'Branch:b2': { confirmed_branch: 'S2' }, 'Branch:b3': { confirmed_branch: 'S3' } });
const STAFF = { confirmed_main_branch: 'Test Branch', confirmed_job_title: 'COACH', confirmed_role: 'coach', confirmed_employment_type: 'FULL_TIME', confirmed_hire_date: '2025-01-01' };
const recordsOf = (table: string) => db.select().from(legacyRecords).where(and(eq(legacyRecords.tenantId, tenantId), eq(legacyRecords.sourceTable, table))).orderBy(legacyRecords.sourceKey);
async function imported(key: string) {
  const record = (await recordsOf('Customer')).find(r => r.sourceKey === key)!;
  const [member] = await db.select().from(members).where(eq(members.id, record.targetId!));
  return { record, member: member! };
}
const phones = async (...keys: string[]) => Promise.all(keys.map(async key => (await imported(key)).member.phone));

it('imports a customer with readable contacts, an encrypted ID number and nothing medical', async () => {
  await source.insert('User', { id: 'd1', name: '虛構醫師', role: 'DOCTOR' });
  await customer('c1', ['b1'], { name: ' 虛構甲 ', age: 41, gender: '女', phoneNumber: '+886 911-222-333', email: ' Kim@Old.test ', address: '虛構路 1 號', emergencyContact: '虛構乙', emergencyPhone: '02-1234-5670',
    dateOfBirth: '1985-06-07 23:59:59.999', nationalId: ' a123456789 ', chiefComplaint: 'COMPLAINT-MARKER', doctorId: 'd1', password: 'PASSWORD-MARKER', remainingSessions: 3, totalSessions: 10 });
  await customer('c2', ['b1'], { nationalId: 'BAD-MARKER*1', gender: '其它', emergencyPhone: '' });
  await source.insert('SessionNote', { id: 'n1', customerId: 'c1', coachId: 'd1', branchId: 'b1', doctorComment: 'REPLY-MARKER' }, { id: 'n2', customerId: 'c1', coachId: 'd1', branchId: 'b1' });
  await run();
  fillBranches();
  fillSheet(reviewDir, 'staff.csv', { 'User:d1': { confirmed_main_branch: 'Test Branch', confirmed_employment_type: 'FREELANCE', confirmed_hire_date: '2025-01-01' } });
  const report = await run(true);
  // Reading lessons does not import them.
  expect(report.reasons).toEqual(['來源表 SessionNote 有 2 筆資料，但尚未支援匯入']);
  expect(report.notes).toEqual(expect.arrayContaining(['主訴 1 筆、醫師指派 1 筆、醫師回覆 1 筆，都沒有匯入', '身分證號格式不符，未匯入（1 筆）：Customer:c2', '性別無法判斷，未匯入（1 筆）：Customer:c2']));
  await source.sql`delete from "SessionNote"`;
  expect((await run(true)).committed).toBe(true);

  const { member, record } = await imported('c1');
  expect(member).toMatchObject({ fullName: '虛構甲', phone: '0911222333', email: 'kim@old.test', gender: 'FEMALE', birthday: '1985-06-07', address: '虛構路 1 號', emergencyContact: '虛構乙', emergencyPhone: '0212345670',
    joinDate: '2025-04-01', status: 'INACTIVE', branchId: TEST_BRANCH_ID, memberCode: 'M000002' });
  expect(member.idNumber).toMatch(/^v1\./);
  expect(decryptField('members.id_number:' + member.id, member.idNumber!)).toBe('A123456789');
  const shown = await (await authRequest('/api/members/' + member.id, { token: await getAuthToken() })).json();
  expect(shown.data).toMatchObject({ idNumber: 'A123456789', address: '虛構路 1 號', emergencyContact: '虛構乙', emergencyPhone: '0212345670' });
  expect((await imported('c2')).member).toMatchObject({ idNumber: null, gender: null, birthday: null, email: null, emergencyPhone: null });
  expect(record.data).toMatchObject({ age: 41, phoneNumber: '+886 911-222-333', remainingSessions: 3, totalSessions: 10 });
  expect(await db.select().from(memberCredentials).where(eq(memberCredentials.memberId, member.id))).toEqual([]);

  const traces = [JSON.stringify(await db.select().from(legacyRecords).where(eq(legacyRecords.tenantId, tenantId))), formatReport(report),
    ...await Promise.all((await readdir(reviewDir)).map(file => readFile(join(reviewDir, file), 'utf8')))].join('\n');
  for (const secret of ['COMPLAINT-MARKER', 'REPLY-MARKER', 'PASSWORD-MARKER', 'BAD-MARKER', '123456789', 'doctorId', 'nationalId', 'chiefComplaint']) expect(traces).not.toContain(secret);
  expect(formatReport(report)).not.toContain('虛構');
});

it('takes the only branch, asks about several or none, and traces every pair', async () => {
  await customer('c1', ['b2']);
  await customer('c2', ['b1', 'b2', 'b3']);
  await customer('c3', []);
  const lesson = (branchId: string) => source.insert('SessionNote', { id: randomUUID(), customerId: 'c2', coachId: 'u', branchId });
  await lesson('b2'); await lesson('b2'); await lesson('b1');
  await run();
  await source.sql`delete from "SessionNote"`;
  const sheet = sheetRows(reviewDir, 'member-branches.csv');
  expect(Object.keys(sheet)).toEqual(['Customer:c2', 'Customer:c3']);
  expect(sheet).toMatchObject({ 'Customer:c2': { old_branches: 'Test Branch;虛構二店;虛構三店', suggested_main_branch: '虛構二店' }, 'Customer:c3': { suggested_main_branch: '' } });
  fillBranches();
  expect((await run(true)).reasons).toEqual(['c2', 'c3'].map(id => `member-branches.csv Customer:${id} confirmed_main_branch：未填寫`));
  fillSheet(reviewDir, 'member-branches.csv', { 'Customer:c2': { confirmed_main_branch: '虛構二店' }, 'Customer:c3': { confirmed_main_branch: '不存在' } });
  expect((await run(true)).reasons).toEqual(['member-branches.csv Customer:c3 confirmed_main_branch：沒有這間舊分店']);
  fillSheet(reviewDir, 'member-branches.csv', { 'Customer:c3': { confirmed_main_branch: '虛構三店' } });
  expect(await run(true)).toMatchObject({ committed: true, tables: { Customer: { IMPORTED: 3 }, _BranchToCustomer: { source: 4, IMPORTED: 4 } } });

  const names = new Map((await db.select().from(branches).where(eq(branches.tenantId, tenantId))).map(b => [b.id, b.name]));
  const placed = await Promise.all(['c1', 'c2', 'c3'].map(async key => {
    const { member } = await imported(key);
    const others = await db.select().from(memberBranches).where(eq(memberBranches.memberId, member.id));
    return [names.get(member.branchId), others.map(o => names.get(o.otherBranchId)).sort()];
  }));
  expect(placed).toEqual([['虛構二店', []], ['虛構二店', ['Test Branch', '虛構三店'].sort()], ['虛構三店', []]]);
  const links = await recordsOf('_BranchToCustomer');
  expect(links.map(r => [r.sourceKey, r.targetTable])).toEqual([['b1|c2', 'member_branches'], ['b2|c1', 'members'], ['b2|c2', 'members'], ['b3|c2', 'member_branches']]);
});

it('lets at most one person keep a shared phone', async () => {
  // The first pair shares a branch, the second does not; 03 is written differently but is the same number.
  await customer('c1', ['b1'], { phoneNumber: '0922111222' });
  await customer('c2', ['b1'], { phoneNumber: '0922111222' });
  await customer('c3', ['b1'], { phoneNumber: '0933111222' });
  await customer('c4', ['b2'], { phoneNumber: '+886-933-111-222' });
  await customer('c5', ['b1'], { phoneNumber: '12345' });
  await customer('c6', ['b1'], { phoneNumber: '0900000000' });
  await customer('c7', ['b1'], { phoneNumber: '0900000000' });
  await customer('c8', ['b1'], { phoneNumber: '' });
  await customer('c9', ['b1'], { phoneNumber: '0944111222' });
  await run();
  fillBranches();
  const sheet = sheetRows(reviewDir, 'phones.csv');
  expect(Object.fromEntries(Object.entries(sheet).map(([id, row]) => [id.slice(9), row.issue]))).toEqual({ c1: 'SHARED', c2: 'SHARED', c3: 'SHARED', c4: 'SHARED', c5: 'INVALID', c6: 'PLACEHOLDER', c7: 'PLACEHOLDER' });
  expect(sheet['Customer:c4']).toMatchObject({ phone: '+886-933-111-222', phone_group: '0933111222', branches: '虛構二店' });
  fillSheet(reviewDir, 'phones.csv', { 'Customer:c1': { confirmed_keep: 'YES' }, 'Customer:c2': { confirmed_keep: 'yes' }, 'Customer:c5': { confirmed_keep: 'YES' }, 'Customer:c3': { confirmed_keep: '虛構' } });
  expect((await run(true)).reasons).toEqual(['phones.csv Customer:c3 confirmed_keep：只能填 YES 或 NO', 'phones.csv Customer:c5 confirmed_keep：這個號碼不能保留', 'phones.csv 同一號碼有多人填 YES：Customer:c1、Customer:c2']);
  fillSheet(reviewDir, 'phones.csv', { 'Customer:c1': { confirmed_keep: 'NO' }, 'Customer:c5': { confirmed_keep: '' }, 'Customer:c3': { confirmed_keep: '' } });
  const report = await run(true);
  expect(report).toMatchObject({ committed: true, reasons: [] });
  expect(report.notes).toContain('共用電話沒有指定保留者，整組留空（2 筆）：Customer:c3、Customer:c4');
  expect(await phones('c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7', 'c8', 'c9')).toEqual(['', '0922111222', '', '', '', '', '', '', '0944111222']);
  expect((await imported('c5')).record.data).toMatchObject({ phoneNumber: '12345' });
});

it('keeps every coach relation and ends those of former coaches', async () => {
  await source.insert('User', { id: 'u1', name: '虛構教練', email: 'u1@old.test' }, { id: 'u2', name: '虛構前教練', isActive: false }, { id: 'u3', name: '虛構早退教練', isActive: false });
  await customer('c1', ['b1'], { coachId: 'u1' });
  await customer('c2', ['b1'], { coachId: 'u2' });
  await customer('c3', ['b1'], { coachId: 'u3' });
  await customer('c4', ['b1']);
  await run();
  fillBranches();
  fillSheet(reviewDir, 'staff.csv', { 'User:u1': STAFF, 'User:u2': { ...STAFF, confirmed_resign_date: '2026-06-30' }, 'User:u3': { ...STAFF, confirmed_resign_date: '2025-02-01' } });
  expect((await run(true)).committed).toBe(true);
  const relation = async (key: string) => db.select({ coach: employees.fullName, role: coachMemberAssignments.role, assignedAt: coachMemberAssignments.assignedAt, unassignedAt: coachMemberAssignments.unassignedAt, tenant: coachMemberAssignments.tenantId })
    .from(coachMemberAssignments).innerJoin(employees, eq(employees.id, coachMemberAssignments.coachId)).where(eq(coachMemberAssignments.memberId, (await imported(key)).member.id));
  const since = new Date('2025-03-31T17:00:00Z');
  expect(await relation('c1')).toEqual([{ coach: '虛構教練', role: 'PRIMARY', assignedAt: since, unassignedAt: null, tenant: tenantId }]);
  expect(await relation('c2')).toMatchObject([{ coach: '虛構前教練', assignedAt: since, unassignedAt: new Date('2026-06-29T16:00:00Z') }]);
  // Left before the member joined: ended, but never before it began.
  expect(await relation('c3')).toMatchObject([{ unassignedAt: since }]);
  expect(await relation('c4')).toEqual([]);

  const [active] = await db.select().from(employees).where(eq(employees.fullName, '虛構教練'));
  const assign = async (key: string) => (await authRequest(`/api/members/${(await imported(key)).member.id}/coaches`, { token: await getAuthToken(), method: 'POST', body: JSON.stringify({ coachId: active!.id, role: 'PRIMARY' }) })).status;
  expect([await assign('c2'), await assign('c1')]).toEqual([201, 409]);
});

it('adds only memberships and a coach to a member the gym already has', async () => {
  await source.insert('User', { id: 'u1', name: '虛構教練' });
  await customer('c1', ['b1', 'b2'], { name: '另一個名字', phoneNumber: '0912-345-678', email: 'new@old.test', coachId: 'u1', nationalId: 'A123456789' });
  await customer('c2', ['b1'], { email: 'MEMBER@test.test' });
  await db.update(members).set({ phone: '0955666777' }).where(eq(members.id, TEST_MEMBER_ID));
  await source.sql`update "Customer" set "phoneNumber" = '0955-666-777' where id = 'c1'`;
  await run();
  fillBranches();
  fillSheet(reviewDir, 'staff.csv', { 'User:u1': STAFF });
  expect(sheetRows(reviewDir, 'existing.csv')).toMatchObject({ 'Customer:c1': { matched_on: 'phone', existing_codes: 'M000001' }, 'Customer:c2': { matched_on: 'email', existing_codes: 'M000001' } });
  expect((await run(true)).reasons).toEqual(['existing.csv Customer:c1 confirmed_person：未填寫', 'existing.csv Customer:c2 confirmed_person：未填寫']);
  fillSheet(reviewDir, 'existing.csv', { 'Customer:c1': { confirmed_person: 'm000001' }, 'Customer:c2': { confirmed_person: 'DIFFERENT' } });
  expect((await run(true)).reasons).toEqual(['existing.csv Customer:c2 confirmed_person：不是同一人，請先改掉重複的 Email 或電話']);
  await source.sql`update "Customer" set email = 'c2@old.test' where id = 'c2'`;

  const [before] = await db.select().from(members).where(eq(members.id, TEST_MEMBER_ID));
  expect((await run(true)).committed).toBe(true);
  const { member, record } = await imported('c1');
  expect(member).toEqual(before);
  expect(record.targetId).toBe(TEST_MEMBER_ID);
  expect(await db.select({ name: branches.name }).from(memberBranches).innerJoin(branches, eq(branches.id, memberBranches.otherBranchId)).where(eq(memberBranches.memberId, TEST_MEMBER_ID))).toEqual([{ name: '虛構二店' }]);
  expect(await db.select().from(coachMemberAssignments).where(and(eq(coachMemberAssignments.memberId, TEST_MEMBER_ID), isNull(coachMemberAssignments.unassignedAt)))).toHaveLength(1);
  expect((await imported('c2')).member.email).toBe('c2@old.test');
});

it('never gives an existing member a second primary coach', async () => {
  await source.insert('User', { id: 'u1', name: '虛構教練' });
  await customer('c1', ['b1'], { email: 'member@test.test', coachId: 'u1' });
  const [coach] = await db.insert(employees).values({ fullName: '現任教練', branchId: TEST_BRANCH_ID, jobTitleId: TEST_JOB_TITLE_ID, employeeCode: 'E00009', employmentType: 'FULL_TIME', hireDate: '2025-01-01', tenantId }).returning();
  await db.insert(coachMemberAssignments).values({ coachId: coach!.id, memberId: TEST_MEMBER_ID, role: 'PRIMARY', tenantId });
  await run();
  fillBranches();
  fillSheet(reviewDir, 'staff.csv', { 'User:u1': STAFF });
  fillSheet(reviewDir, 'existing.csv', { 'Customer:c1': { confirmed_person: 'M000001' } });
  const report = await run(true);
  expect(report.committed).toBe(true);
  expect(report.notes).toContain('現有會員已有主要教練，未加入舊系統的教練（1 筆）：Customer:c1');
  expect(await db.select({ coachId: coachMemberAssignments.coachId }).from(coachMemberAssignments).where(eq(coachMemberAssignments.memberId, TEST_MEMBER_ID))).toEqual([{ coachId: coach!.id }]);
});

it('does not hand a phone of an existing member to someone else', async () => {
  // Both share the number of a current member; neither is that member.
  await db.update(members).set({ phone: '0955666777' }).where(eq(members.id, TEST_MEMBER_ID));
  await customer('c1', ['b1'], { phoneNumber: '0955666777' });
  await customer('c2', ['b1'], { phoneNumber: '0955666777' });
  await run();
  fillBranches();
  fillSheet(reviewDir, 'existing.csv', { 'Customer:c1': { confirmed_person: 'DIFFERENT' }, 'Customer:c2': { confirmed_person: 'DIFFERENT' } });
  fillSheet(reviewDir, 'phones.csv', { 'Customer:c1': { confirmed_keep: 'YES' } });
  expect((await run(true)).reasons).toEqual(['existing.csv Customer:c1 confirmed_person：不是同一人，請先改掉重複的 Email 或電話']);
  fillSheet(reviewDir, 'phones.csv', { 'Customer:c1': { confirmed_keep: '' } });
  expect((await run(true)).committed).toBe(true);
  expect(await phones('c1', 'c2')).toEqual(['', '']);
});

it('reminds about late birthdays without blocking, and refuses what has no name or a repeated email', async () => {
  await customer('c1', ['b1'], { dateOfBirth: '2021-01-01 00:00:00' });
  await customer('c2', ['b1'], { dateOfBirth: '2021-01-02 00:00:00' });
  await customer('c3', ['b1'], { email: 'not an address', emergencyContact: '字'.repeat(101) });
  await run();
  fillBranches();
  expect(sheetRows(reviewDir, 'birthdays.csv')).toEqual({ 'Customer:c2': { source_table: 'Customer', source_key: 'c2', name: '虛構學員c2', birthday: '2021-01-02' } });
  const report = await run();
  expect(report.reasons).toEqual([]);
  expect(report.notes).toEqual(expect.arrayContaining(['Email 格式不符，未匯入（1 筆）：Customer:c3', '緊急聯絡人過長，未匯入（1 筆）：Customer:c3']));
  await customer('c4', ['b1'], { name: ' ', email: 'twin@old.test' });
  await customer('c5', ['b1'], { email: 'Twin@old.test' });
  expect((await run(true)).reasons).toEqual(['Customer:c4、Customer:c5 的 Email 相同', 'Customer:c4 沒有姓名或姓名過長']);
});

it('numbers new members in one go, in the order they joined', async () => {
  await db.update(members).set({ memberCode: 'M000740' }).where(eq(members.id, TEST_MEMBER_ID));
  await source.sql`insert into "Customer" (id, name, "phoneNumber", "createdAt") select 'm' || lpad(i::text, 4, '0'), '虛構學員' || i, '0966' || lpad(i::text, 6, '0'), timestamp '2025-01-01' - i * interval '1 day' from generate_series(1, 1200) i`;
  await source.sql`insert into "_BranchToCustomer" select 'b1', id from "Customer"`;
  await run();
  fillBranches();
  expect(await run(true)).toMatchObject({ committed: true, tables: { Customer: { IMPORTED: 1200 }, _BranchToCustomer: { IMPORTED: 1200 } } });
  expect([(await imported('m1200')).member.memberCode, (await imported('m0001')).member.memberCode]).toEqual(['M000741', 'M001940']);
});

it('waits for a member being created at the desk instead of deadlocking with it', async () => {
  await customer('c1', ['b1']);
  await run();
  fillBranches();
  const desk = { fullName: '虛構現場會員', phone: '', branchId: TEST_BRANCH_ID, joinDate: '2026-12-31', tenantId };
  let memberCode!: string;
  const report = await whileUncommitted(async tx => { memberCode = await nextMemberCode(tx); }, () => run(true),
    tx => tx.insert(members).values({ ...desk, memberCode }));
  expect(report.committed).toBe(true);
  expect([memberCode, (await imported('c1')).member.memberCode]).toEqual(['M000002', 'M000003']);
});
