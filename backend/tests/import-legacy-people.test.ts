import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hash } from '@node-rs/argon2';
import { and, eq, inArray, ne } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import app from '../src/app.js';
import { auditLogs, branches, db, employeeBranches, employees, jobTitles, legacyRecords, users } from '../src/db/index.js';
import { people } from '../src/db/legacy/people.js';
import { formatReport, importLegacy } from '../src/db/legacy/run.js';
import { cleanupTestFixtures, createTestFixtures, TEST_BRANCH_ID, TEST_EMPLOYEE_ID, TEST_JOB_TITLE_ID, TEST_TENANT_ID as tenantId, TEST_USER_EMAIL, TEST_USER_ID } from './helpers.js';
import { createLegacySource, fillSheet, sheetRows, type LegacySourceFixture } from './legacy-source-fixture.js';

const PASSWORD = 'OldPassword123!';
let source: LegacySourceFixture, reviewDir: string, oldHash: string;
beforeAll(async () => { source = await createLegacySource(); oldHash = await hash(PASSWORD); });
beforeEach(async () => {
  await cleanupTestFixtures();
  await createTestFixtures();
  await db.insert(jobTitles).values({ name: '教練', code: 'COACH', tenantId });
  await source.clear();
  reviewDir = await mkdtemp(join(tmpdir(), 'legacy-'));
  await source.insert('Branch', { id: 'b1', name: 'Test Branch' }, { id: 'b2', name: '虛構二店', address: '虛構路 2 號' }, { id: 'b3', name: '虛構三店' });
});
afterAll(async () => { await source.drop(); await cleanupTestFixtures(); });

const run = (commit = false) => importLegacy({ sourceUrl: source.url, tenantId, sourceSystem: 'old', cutover: '2027-01-01', commit, reviewDir, importers: [people] });
const user = (id: string, values: Record<string, unknown> = {}) => source.insert('User', { id, name: '虛構職員', email: id + '@old.test', password: oldHash, createdAt: '2025-03-31 17:00:00', ...values });
const link = (branch: string, person: string) => source.insert('_BranchToUser', { A: branch, B: person });
const lesson = (coachId: string, branchId: string | null, date: string, appointmentId?: string) =>
  source.insert('SessionNote', { id: randomUUID(), coachId, customerId: 'c', branchId, date, appointmentId: appointmentId ?? null });
const fillBranches = () => fillSheet(reviewDir, 'branches.csv', { 'Branch:b1': { confirmed_branch: 'TST001' }, 'Branch:b2': { confirmed_branch: 'NEW' }, 'Branch:b3': { confirmed_branch: 'new' } });
const COMPLETE = { confirmed_main_branch: '虛構二店', confirmed_job_title: 'COACH', confirmed_role: 'coach', confirmed_employment_type: 'FULL_TIME', confirmed_hire_date: '2025-04-01' };
const imported = async (key: string) => {
  const [record] = await db.select().from(legacyRecords).where(and(eq(legacyRecords.tenantId, tenantId), eq(legacyRecords.sourceTable, 'User'), eq(legacyRecords.sourceKey, key)));
  const [employee] = await db.select().from(employees).where(eq(employees.id, record!.targetId!));
  return { record: record!, employee: employee!, others: await db.select({ branch: branches.name, canTeach: employeeBranches.canTeach }).from(employeeBranches)
    .innerJoin(branches, eq(branches.id, employeeBranches.otherBranchId)).where(eq(employeeBranches.employeeId, employee!.id)).orderBy(branches.name) };
};
const login = (email: string, password: string) => app.request('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }) });

it('suggests from old lessons and reads only what was confirmed', async () => {
  await user('u1');
  await user('u2', { role: 'ADMIN' });
  await user('u3', { isActive: false });
  await link('b1', 'u1'); await link('b2', 'u1');
  // b1 leads overall, b2 since the last three months; the second lesson takes its branch from the appointment.
  await lesson('u1', 'b1', '2026-01-05 02:00:00'); await lesson('u1', 'b1', '2026-01-06 02:00:00'); await lesson('u1', 'b1', '2026-01-07 02:00:00');
  await source.insert('Appointment', { id: 'a1', coachId: 'u1', studentId: 'c', branchId: 'b2', startTime: '2026-11-01 02:00:00', endTime: '2026-11-01 03:00:00' });
  await lesson('u1', null, '2026-11-01 02:00:00', 'a1');
  // 30 September 16:30 UTC is already October in Taipei; 15:30 is not.
  await lesson('u1', 'b2', '2026-09-30 16:30:00'); await lesson('u1', 'b1', '2026-09-30 15:30:00');
  await lesson('u3', 'b3', '2026-02-01 20:00:00');
  // A tie is not a suggestion.
  await lesson('u2', 'b1', '2026-11-01 02:00:00'); await lesson('u2', 'b2', '2026-11-01 02:00:00');

  const report = await run(true);
  expect(report.committed).toBe(false);
  const branchSheet = sheetRows(reviewDir, 'branches.csv');
  expect([branchSheet['Branch:b1']!.suggested_branch, branchSheet['Branch:b2']!.suggested_branch]).toEqual(['TST001', '']);
  const staff = sheetRows(reviewDir, 'staff.csv');
  expect(staff['User:u1']).toMatchObject({ old_branches: 'Test Branch;虛構二店', suggested_main_branch: '虛構二店', suggested_teachable_branches: '虛構二店',
    suggested_job_title: 'COACH', suggested_role: 'coach', suggested_hire_date: '2025-04-01', suggested_resign_date: '' });
  expect(staff['User:u2']).toMatchObject({ suggested_main_branch: '', suggested_teachable_branches: 'Test Branch;虛構二店', suggested_job_title: '', suggested_role: '' });
  expect(staff['User:u3']).toMatchObject({ suggested_main_branch: '虛構三店', suggested_teachable_branches: '', suggested_resign_date: '2026-02-02' });
  // Every blank is a reason although each has a suggestion.
  const missing = (id: string, ...columns: string[]) => columns.map(column => `staff.csv User:${id} confirmed_${column}：未填寫`);
  const required = ['main_branch', 'job_title', 'role', 'employment_type', 'hire_date'];
  expect(report.reasons).toEqual(expect.arrayContaining([...['b1', 'b2', 'b3'].map(id => `branches.csv Branch:${id} confirmed_branch：未填寫`),
    ...missing('u1', ...required), ...missing('u2', ...required), ...missing('u3', ...required, 'resign_date')]));
  expect(formatReport(report)).not.toContain('虛構職員');
});

it('imports branches, staff, memberships and accounts, and keeps answers across dry runs', async () => {
  await user('u1', { name: ' 虛構教練 ', email: 'Coach@Old.test', phoneNumber: '0922000111', title: '虛構頭銜', googleAccessToken: 'SECRET-MARKER', googleRefreshToken: 'SECRET-MARKER', googleId: 'SECRET-MARKER' });
  await user('u2', { email: null });
  await link('b1', 'u1'); await link('b2', 'u1'); await link('b2', 'u2');
  await run();
  fillBranches();
  fillSheet(reviewDir, 'staff.csv', {
    // As Excel rewrites a date.
    'User:u1': { ...COMPLETE, confirmed_teachable_branches: 'Test Branch； 虛構三店', confirmed_hire_date: '2025/4/1' },
    'User:u2': { ...COMPLETE, confirmed_role: '', confirmed_employment_type: 'PART_TIME' },
  });
  const filled = await Promise.all(['branches.csv', 'staff.csv'].map(file => readFile(join(reviewDir, file), 'utf8')));
  expect((await run()).reasons).toEqual([]);
  expect(await Promise.all(['branches.csv', 'staff.csv'].map(file => readFile(join(reviewDir, file), 'utf8')))).toEqual(filled);
  const before = await db.select({ id: auditLogs.id }).from(auditLogs);

  const report = await run(true);
  expect(report).toMatchObject({ committed: true, reasons: [], tables: { Branch: { IMPORTED: 3 }, User: { IMPORTED: 2 }, _BranchToUser: { source: 3, IMPORTED: 3 } } });
  expect(report.notes).toEqual(expect.arrayContaining(['沒有 Email，只建立員工、不建立帳號（1 筆）：User:u2', '新增了舊名單沒有的可授課分店（1 筆）：User:u1']));
  expect(await db.select({ id: auditLogs.id }).from(auditLogs)).toHaveLength(before.length + 1);

  const tenantBranches = await db.select().from(branches).where(eq(branches.tenantId, tenantId));
  expect(tenantBranches.map(b => b.name).sort()).toEqual(['Test Branch', '虛構三店', '虛構二店']);
  const second = tenantBranches.find(b => b.name === '虛構二店')!;
  expect(second).toMatchObject({ address: '虛構路 2 號', type: 'BRANCH', status: 'published' });
  expect(new Set(tenantBranches.map(b => b.code)).size).toBe(3);

  const coach = await imported('u1');
  expect(coach.employee).toMatchObject({ fullName: '虛構教練', email: 'coach@old.test', phone: '0922000111', status: 'ACTIVE', employmentType: 'FULL_TIME', hireDate: '2025-04-01', resignDate: null, employeeCode: 'E00001', branchId: second.id });
  expect(coach.others).toEqual([{ branch: 'Test Branch', canTeach: true }, { branch: '虛構三店', canTeach: true }]);
  expect(coach.record.data).toMatchObject({ name: ' 虛構教練 ', email: 'Coach@Old.test', role: 'COACH', title: '虛構頭銜', isActive: true });
  const [account] = await db.select().from(users).where(eq(users.id, coach.employee.userId!));
  expect(account).toMatchObject({ email: 'coach@old.test', role: 'coach', isActive: true, employeeId: coach.employee.id, tenantId });
  expect(account!.passwordHash).toMatch(/^\$argon2id\$/);
  expect(account!.passwordHash).not.toBe(oldHash);
  expect((await login('coach@old.test', PASSWORD)).status).toBe(401);

  const other = await imported('u2');
  expect(other.employee).toMatchObject({ email: null, userId: null, employeeCode: 'E00002', employmentType: 'PART_TIME' });
  const all = JSON.stringify(await db.select().from(legacyRecords).where(eq(legacyRecords.tenantId, tenantId)));
  for (const secret of ['SECRET-MARKER', oldHash, 'password', 'google']) expect(all).not.toContain(secret);
  for (const file of await readdir(reviewDir)) expect(await readFile(join(reviewDir, file), 'utf8')).not.toContain('SECRET-MARKER');
});

it('gives nobody a role by itself, nor one a gym account may not have', async () => {
  await user('u1', { role: 'ADMIN' });
  await run();
  fillBranches();
  fillSheet(reviewDir, 'staff.csv', { 'User:u1': { ...COMPLETE, confirmed_role: '' } });
  expect((await run(true)).reasons).toEqual(['staff.csv User:u1 confirmed_role：未填寫']);
  for (const [cells, column, why] of [
    [{ confirmed_role: 'super_admin' }, 'role', '不是可用的角色'], [{ confirmed_main_branch: 'SECRET-MARKER' }, 'main_branch', '沒有這間舊分店'],
    [{ confirmed_teachable_branches: '虛構二店;SECRET-MARKER' }, 'teachable_branches', '沒有這間舊分店'], [{ confirmed_job_title: 'SECRET-MARKER' }, 'job_title', '找不到唯一的職稱'],
    [{ confirmed_employment_type: 'SECRET-MARKER' }, 'employment_type', '不是可用的僱用類型'], [{ confirmed_hire_date: '2026-02-30' }, 'hire_date', '不是有效日期'],
    [{ confirmed_resign_date: '2026-02-01' }, 'resign_date', '在職人員不可填寫'],
  ] as const) {
    fillSheet(reviewDir, 'staff.csv', { 'User:u1': { ...COMPLETE, confirmed_teachable_branches: '', confirmed_resign_date: '', ...cells } });
    expect((await run(true)).reasons).toEqual([`staff.csv User:u1 confirmed_${column}：${why}`]);
  }
  fillSheet(reviewDir, 'staff.csv', { 'User:u1': { ...COMPLETE, confirmed_role: 'admin', confirmed_resign_date: '' } });
  expect((await run(true)).committed).toBe(true);
  expect(await db.select({ role: users.role }).from(users).where(eq(users.email, 'u1@old.test'))).toEqual([{ role: 'admin' }]);
});

it('keeps former staff and doctors out', async () => {
  await user('u1', { isActive: false });
  await user('d1', { role: 'DOCTOR' });
  await run();
  fillBranches();
  const staff = sheetRows(reviewDir, 'staff.csv');
  expect(staff['User:d1']).toMatchObject({ suggested_job_title: 'DOCTOR', suggested_role: 'staff' });
  const doctor = { confirmed_main_branch: 'Test Branch', confirmed_employment_type: 'FREELANCE', confirmed_hire_date: '2025-04-01' };
  fillSheet(reviewDir, 'staff.csv', { 'User:u1': { ...COMPLETE, confirmed_resign_date: '2025-03-01' }, 'User:d1': { ...doctor, confirmed_role: 'admin' } });
  expect((await run(true)).reasons).toEqual(['staff.csv User:d1 confirmed_role：醫師固定為 staff', 'staff.csv User:u1 confirmed_resign_date：離職日不可早於到職日']);
  fillSheet(reviewDir, 'staff.csv', { 'User:u1': { confirmed_resign_date: '2026-06-30' }, 'User:d1': { confirmed_role: '' } });
  expect((await run(true)).committed).toBe(true);

  expect((await imported('u1')).employee).toMatchObject({ status: 'RESIGNED', resignDate: '2026-06-30' });
  const { employee } = await imported('d1');
  const [title] = await db.select().from(jobTitles).where(eq(jobTitles.id, employee.jobTitleId));
  expect(title).toMatchObject({ code: 'DOCTOR', permissionsConfig: {}, tenantId });
  expect(await db.select({ email: users.email, role: users.role, isActive: users.isActive }).from(users)
    .where(inArray(users.email, ['u1@old.test', 'd1@old.test'])).orderBy(users.email))
    .toEqual([{ email: 'd1@old.test', role: 'staff', isActive: false }, { email: 'u1@old.test', role: 'coach', isActive: false }]);
});

it('refuses a DOCTOR title that already carries permissions', async () => {
  await db.insert(jobTitles).values({ name: '醫師', code: 'DOCTOR', tenantId, permissionsConfig: { members: { read: true } } });
  await user('d1', { role: 'DOCTOR' });
  await run();
  fillBranches();
  fillSheet(reviewDir, 'staff.csv', { 'User:d1': { confirmed_main_branch: 'Test Branch', confirmed_employment_type: 'FREELANCE', confirmed_hire_date: '2025-04-01' } });
  expect((await run(true)).reasons).toEqual(['現有的 DOCTOR 職稱帶有權限，請先移除其權限']);
});

it('adds only memberships to someone the gym already has', async () => {
  await user('u1', { name: '另一個名字', email: TEST_USER_EMAIL.toUpperCase(), phoneNumber: '0933000111', role: 'ADMIN' });
  await user('u2', { email: 'other@old.test', phoneNumber: '+886 933-222-333' });
  await link('b1', 'u1'); await link('b2', 'u1'); await link('b3', 'u1');
  await db.update(employees).set({ phone: '0933222333' }).where(eq(employees.id, TEST_EMPLOYEE_ID));
  await run();
  fillBranches();
  expect(sheetRows(reviewDir, 'existing.csv')).toMatchObject({
    'User:u1': { matched_on: 'email', existing_codes: 'EMP001', confirmed_person: '' }, 'User:u2': { matched_on: 'phone', existing_codes: 'EMP001' } });
  fillSheet(reviewDir, 'staff.csv', { 'User:u1': { confirmed_teachable_branches: '虛構二店' } });
  const undecided = (id: string) => `existing.csv User:${id} confirmed_person：未填寫`;
  expect((await run(true)).reasons).toEqual([undecided('u1'), undecided('u2')]);
  fillSheet(reviewDir, 'existing.csv', { 'User:u1': { confirmed_person: 'EMP001' }, 'User:u2': { confirmed_person: 'EMP001' } });
  expect((await run(true)).reasons).toEqual(['existing.csv 多個來源指定為同一人：User:u1、User:u2']);
  fillSheet(reviewDir, 'existing.csv', { 'User:u2': { confirmed_person: 'DIFFERENT' } });
  expect((await run(true)).reasons).toEqual(['existing.csv User:u2 confirmed_person：不是同一人，請先改掉重複的 Email 或電話']);
  fillSheet(reviewDir, 'existing.csv', { 'User:u2': { confirmed_person: 'SECRET-MARKER' } });
  expect((await run(true)).reasons).toEqual(['existing.csv User:u2 confirmed_person：不是列出的編號或 DIFFERENT']);
  await source.sql`delete from "User" where id = 'u2'`;
  const [kept] = await db.insert(branches).values({ name: '虛構三店', code: 'S3', tenantId }).returning();
  fillSheet(reviewDir, 'branches.csv', { 'Branch:b3': { confirmed_branch: 'S3' } });
  fillSheet(reviewDir, 'staff.csv', { 'User:u1': { confirmed_teachable_branches: '虛構二店;虛構三店' } });
  await db.insert(employeeBranches).values({ tenantId, employeeId: TEST_EMPLOYEE_ID, otherBranchId: kept!.id });

  const read = async () => [await db.select().from(employees).where(eq(employees.tenantId, tenantId)), await db.select().from(users).where(eq(users.tenantId, tenantId))];
  const before = await read();
  const report = await run(true);
  expect(report.committed).toBe(true);
  expect(report.notes).toContain('現有人員已隸屬但不可授課的分店維持原設定，請在後台修改（1 筆）：User:u1');
  expect(await read()).toEqual(before);
  const { record, employee, others } = await imported('u1');
  expect([record.targetTable, employee.id, employee.branchId]).toEqual(['employees', TEST_EMPLOYEE_ID, TEST_BRANCH_ID]);
  expect(others).toEqual([{ branch: '虛構三店', canTeach: false }, { branch: '虛構二店', canTeach: true }]);
});

it('stops at accounts it cannot place: no employee behind it, or one address twice', async () => {
  await db.insert(users).values({ email: 'owner@old.test', role: 'admin', tenantId });
  await user('u1', { email: 'Owner@old.test' });
  await user('u2', { email: 'twin@old.test' });
  await user('u3', { email: 'TWIN@old.test' });
  await user('u4', { name: '  ' });
  await run();
  fillBranches();
  fillSheet(reviewDir, 'staff.csv', Object.fromEntries(['u1', 'u2', 'u3', 'u4'].map(id => ['User:' + id, COMPLETE])));
  expect((await run(true)).reasons.sort()).toEqual(['User:u1 的 Email 屬於一個沒有員工資料的現有帳號，請先在後台為它建立員工', 'User:u2、User:u3 的 Email 相同', 'User:u4 沒有姓名或姓名過長'].sort());
});

it('maps each old branch to exactly one open branch', async () => {
  await db.insert(branches).values([{ name: '已封存', code: 'GONE', status: 'archived', tenantId }, { name: '同名店', code: 'S1', tenantId }, { name: '同名店', code: 'S2', tenantId }]);
  await run();
  fillSheet(reviewDir, 'branches.csv', { 'Branch:b1': { confirmed_branch: 'TST001' }, 'Branch:b2': { confirmed_branch: 'test branch' }, 'Branch:b3': { confirmed_branch: 'GONE' } });
  expect((await run(true)).reasons).toEqual(['branches.csv Branch:b2 confirmed_branch：找不到唯一的現有分店', 'branches.csv Branch:b3 confirmed_branch：找不到唯一的現有分店']);
  fillSheet(reviewDir, 'branches.csv', { 'Branch:b2': { confirmed_branch: 'Test Branch' }, 'Branch:b3': { confirmed_branch: '同名店' } });
  expect((await run(true)).reasons).toEqual(['branches.csv Branch:b3 confirmed_branch：找不到唯一的現有分店', 'branches.csv 多間舊分店指定為同一間：Branch:b1、Branch:b2']);
  fillSheet(reviewDir, 'branches.csv', { 'Branch:b2': { confirmed_branch: 'S1' }, 'Branch:b3': { confirmed_branch: 'S2' } });
  expect((await run(true)).committed).toBe(true);
  expect(await db.select().from(branches).where(and(eq(branches.tenantId, tenantId), ne(branches.id, TEST_BRANCH_ID)))).toHaveLength(3);
});

it('continues the employee numbers of the gym', async () => {
  await db.insert(employees).values({ fullName: '虛構同事', branchId: TEST_BRANCH_ID, jobTitleId: TEST_JOB_TITLE_ID, employeeCode: 'E00041', employmentType: 'FULL_TIME', hireDate: '2025-01-01', tenantId });
  await user('u1', { createdAt: '2025-01-02 00:00:00' });
  await user('u2', { createdAt: '2025-01-01 00:00:00' });
  await run();
  fillBranches();
  fillSheet(reviewDir, 'staff.csv', { 'User:u1': COMPLETE, 'User:u2': COMPLETE });
  expect((await run(true)).committed).toBe(true);
  expect([(await imported('u2')).employee.employeeCode, (await imported('u1')).employee.employeeCode]).toEqual(['E00042', 'E00043']);
  expect(await db.select({ employeeId: users.employeeId }).from(users).where(eq(users.id, TEST_USER_ID))).toEqual([{ employeeId: TEST_EMPLOYEE_ID }]);
});
