import { randomUUID } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { hash, verify } from '@node-rs/argon2';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import app from '../src/app.js';
import { db, auditLogs, employees, employeeShifts, jobTitles, promotionRecords, salaryRecords, sessions, shiftSchedules, users } from '../src/db/index.js';
import { runAsSystem } from '../src/services/audit-context.js';
import { applyDuePromotions } from '../src/services/promotions.js';
import { addDays, localToday } from '../src/utils/report-dates.js';
import {
  authRequest, createTestFixtures, cleanupTestFixtures, getAuthToken,
  TEST_TENANT_ID as tenantId, TEST_BRANCH_ID as branchId, TEST_EMPLOYEE_ID, TEST_USER_ID,
} from './helpers.js';

const PASSWORD = 'Revert-Pass123!';
const ALL = Object.fromEntries(['members', 'employees', 'hr', 'branches'].map(key => [key, { read: true, create: true, update: true, delete: true }]));
const today = localToday();
const month = today.slice(0, 7);
let admin: string;
let manager: string;
let managerTitle: string;
let lowTitle: string;
let highTitle: string;
let boss: { employeeId: string; userId: string; token: string; email: string };

async function title(level: number, permissionsConfig: object = {}) {
  const id = randomUUID();
  await db.insert(jobTitles).values({ id, name: '職稱' + level, code: 'T' + id.slice(0, 8), level, permissionsConfig, tenantId });
  return id;
}

async function person(jobTitleId = lowTitle, extra: Partial<typeof employees.$inferInsert> = {}) {
  const id = randomUUID();
  await db.insert(employees).values({ id, fullName: '員工' + id.slice(0, 4), employeeCode: 'R-' + id.slice(0, 8), branchId,
    jobTitleId, status: 'ACTIVE', employmentType: 'FULL_TIME', hireDate: '2020-01-01', basicSalary: '30000', tenantId, ...extra });
  return id;
}

async function login(email: string, password = PASSWORD) {
  return app.request('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }) });
}

async function account(role: 'admin' | 'manager' | 'staff', jobTitleId = lowTitle) {
  const employeeId = await person(jobTitleId);
  const email = `revert-${employeeId.slice(0, 8)}@gym.test`;
  const [{ id }] = await db.insert(users).values({ email, passwordHash: await hash(PASSWORD), role, employeeId, tenantId, isActive: true }).returning({ id: users.id });
  await db.update(employees).set({ userId: id }).where(eq(employees.id, employeeId));
  const token = (await (await login(email)).json()).data.token as string;
  return { employeeId, userId: id, email, token };
}

/** Performs a request and returns the operation it produced. */
async function op(token: string, method: string, path: string, body?: object) {
  const marker = randomUUID();
  const res = await authRequest(path, { token, method, headers: { 'User-Agent': marker }, ...(body && { body: JSON.stringify(body) }) });
  const json = await res.json();
  expect(res.status, JSON.stringify(json)).toBeLessThan(300);
  const [row] = await db.select().from(auditLogs).where(eq(auditLogs.userAgent, marker));
  return { id: row.operationId!, data: json.data };
}

const base = '/api/audit-logs/operations/';
const revert = (id: string, token = admin) => authRequest(base + id + '/revert', { token, method: 'POST', body: JSON.stringify({ reason: '登錄錯誤' }) });
const preview = async (id: string, token = admin) => (await (await authRequest(base + id, { token })).json()).revert;
const undone = (id: string) => db.select().from(auditLogs).where(eq(auditLogs.revertsOperationId, id));

async function succeeds(id: string, token = admin) {
  const shown = await preview(id, token);
  expect(shown.reason).toBeNull();
  expect(shown).toMatchObject({ revertible: true, mode: 'flow' });
  expect(shown.effects.length).toBeGreaterThan(0);
  expect(await undone(id)).toHaveLength(0);
  const res = await revert(id, token);
  expect(res.status, await res.clone().text()).toBe(200);
}

async function refused(id: string, message: string, status = 409, token = admin) {
  const shown = await preview(id, token);
  expect(shown.revertible).toBe(false);
  expect(shown.reason).toContain(message);
  const res = await revert(id, token);
  expect(res.status, await res.clone().text()).toBe(status);
  expect((await res.json()).error).toContain(message);
  expect(await undone(id)).toHaveLength(0);
}

const user = async (id: string) => (await db.select().from(users).where(eq(users.id, id)))[0];
const employee = async (id: string) => (await db.select().from(employees).where(eq(employees.id, id)))[0];
const jobTitle = async (id: string) => (await db.select().from(jobTitles).where(eq(jobTitles.id, id)))[0];
const slip = (employeeId: string, period = month, status: 'APPROVED' | 'PENDING' = 'APPROVED') =>
  db.insert(salaryRecords).values({ employeeId, branchId, period, baseSalary: '30000', netSalary: '30000', status, tenantId });
const newEmail = () => `n-${randomUUID().slice(0, 8)}@gym.test`;
const newAccount = async (token: string, role = 'staff', jobTitleId = lowTitle) => {
  const employeeId = await person(jobTitleId);
  const email = newEmail();
  const created = await op(token, 'POST', '/api/users', { email, password: PASSWORD, role, employeeId });
  return { ...created, userId: created.data.id as string, employeeId, email };
};

beforeAll(async () => {
  await createTestFixtures();
  admin = await getAuthToken();
  managerTitle = await title(50, ALL);
  lowTitle = await title(10);
  highTitle = await title(90, ALL);
  manager = (await account('manager', managerTitle)).token;
  boss = await account('admin', highTitle);
});

afterAll(async () => {
  await db.delete(salaryRecords).where(eq(salaryRecords.tenantId, tenantId));
  await db.delete(promotionRecords).where(eq(promotionRecords.tenantId, tenantId));
  await db.delete(employeeShifts).where(inArray(employeeShifts.employeeId,
    db.select({ id: employees.id }).from(employees).where(eq(employees.tenantId, tenantId))));
  await db.delete(shiftSchedules).where(eq(shiftSchedules.tenantId, tenantId));
  await cleanupTestFixtures();
});

describe('accounts', () => {
  it('undoes a new account, refusing once it was edited or is referenced', async () => {
    const made = await newAccount(admin);
    await succeeds(made.id);
    expect(await user(made.userId)).toBeUndefined();
    expect((await employee(made.employeeId)).userId).toBeNull();

    const edited = await newAccount(admin);
    await op(admin, 'PATCH', '/api/users/' + edited.userId, { role: 'marketing' });
    await refused(edited.id, '帳號建立後已被修改');
    expect(await user(edited.userId)).toMatchObject({ role: 'marketing' });

    const used = await newAccount(admin);
    await db.insert(salaryRecords).values({ employeeId: TEST_EMPLOYEE_ID, branchId, period: '2001-01', baseSalary: '1', netSalary: '1',
      approvedByUserId: used.userId, tenantId });
    await refused(used.id, '請改為停用');
    expect(await user(used.userId)).toBeDefined();
  });

  it('lets a manager undo their own new account but not one that now outranks them', async () => {
    const mine = await newAccount(manager);
    await succeeds(mine.id, manager);
    const raised = await newAccount(manager);
    await db.update(employees).set({ jobTitleId: highTitle }).where(eq(employees.id, raised.employeeId));
    await refused(raised.id, '權限高於自己', 403, manager);
  });

  it('restores role, email, active state and link, ending sessions when disabling again', async () => {
    const made = await newAccount(admin);
    const changed = await op(admin, 'PATCH', '/api/users/' + made.userId, { role: 'marketing', email: newEmail(), isActive: false });
    await succeeds(changed.id);
    expect(await user(made.userId)).toMatchObject({ role: 'staff', email: made.email, isActive: true });

    await op(admin, 'PATCH', '/api/users/' + made.userId, { isActive: false });
    const enabled = await op(admin, 'PATCH', '/api/users/' + made.userId, { isActive: true });
    expect((await login(made.email)).status).toBe(200);
    expect((await preview(enabled.id)).revertible).toBe(true);
    expect(await db.select().from(sessions).where(eq(sessions.userId, made.userId))).not.toHaveLength(0);
    await succeeds(enabled.id);
    expect(await user(made.userId)).toMatchObject({ isActive: false });
    expect(await db.select().from(sessions).where(eq(sessions.userId, made.userId))).toHaveLength(0);

    const other = await person();
    const relinked = await op(admin, 'PATCH', '/api/users/' + made.userId, { employeeId: other });
    await succeeds(relinked.id);
    expect((await user(made.userId)).employeeId).toBe(made.employeeId);
    expect((await employee(made.employeeId)).userId).toBe(made.userId);
    expect((await employee(other)).userId).toBeNull();
  });

  it('refuses a taken email, a later edit, self-downgrade and higher ranks', async () => {
    const made = await newAccount(admin);
    const renamed = await op(admin, 'PATCH', '/api/users/' + made.userId, { email: newEmail() });
    const squatter = await person();
    await op(admin, 'POST', '/api/users', { email: made.email, password: PASSWORD, role: 'staff', employeeId: squatter });
    await refused(renamed.id, '已被其他帳號使用');

    const first = await op(admin, 'PATCH', '/api/users/' + made.userId, { role: 'marketing' });
    await op(admin, 'PATCH', '/api/users/' + made.userId, { role: 'hr' });
    await refused(first.id, '又被變更');
    expect((await user(made.userId)).role).toBe('hr');

    const promoted = await account('manager', managerTitle);
    const upgrade = await op(admin, 'PATCH', '/api/users/' + promoted.userId, { role: 'admin' });
    await refused(upgrade.id, '無法降級自己的帳號', 409, promoted.token);
    expect((await user(promoted.userId)).role).toBe('admin');

    const local = await newAccount(manager);
    const edit = await op(manager, 'PATCH', '/api/users/' + local.userId, { isActive: false });
    await db.update(employees).set({ jobTitleId: highTitle }).where(eq(employees.id, local.employeeId));
    await refused(edit.id, '權限高於自己', 403, manager);
    expect((await user(local.userId)).isActive).toBe(false);
  });

  it('recreates a deleted account disabled and without a usable password', async () => {
    const made = await newAccount(admin);
    const before = await user(made.userId);
    const gone = await op(admin, 'DELETE', '/api/users/' + made.userId);
    await succeeds(gone.id);
    const after = await user(made.userId);
    expect(after).toMatchObject({ email: made.email, role: 'staff', employeeId: made.employeeId, isActive: false });
    expect(after.passwordHash).toBeTruthy();
    expect(await verify(after.passwordHash!, PASSWORD)).toBe(false);
    expect(after.createdAt).toEqual(before.createdAt);
    expect((await employee(made.employeeId)).userId).toBe(made.userId);
    expect((await login(made.email)).status).toBe(401);
  });

  it('refuses to recreate over a taken email or employee, or above the actor', async () => {
    const byEmail = await newAccount(admin);
    const first = await op(admin, 'DELETE', '/api/users/' + byEmail.userId);
    await op(admin, 'POST', '/api/users', { email: byEmail.email, password: PASSWORD, role: 'staff', employeeId: await person() });
    await refused(first.id, '已被其他帳號使用');

    const byEmployee = await newAccount(admin);
    const second = await op(admin, 'DELETE', '/api/users/' + byEmployee.userId);
    await op(admin, 'POST', '/api/users', { email: newEmail(), password: PASSWORD, role: 'staff', employeeId: byEmployee.employeeId });
    await refused(second.id, '此員工已有帳號');
    expect(await user(byEmployee.userId)).toBeUndefined();

    const local = await newAccount(manager);
    const third = await op(manager, 'DELETE', '/api/users/' + local.userId);
    await db.update(employees).set({ jobTitleId: highTitle }).where(eq(employees.id, local.employeeId));
    await refused(third.id, '權限高於自己', 403, manager);
    await db.update(employees).set({ jobTitleId: lowTitle }).where(eq(employees.id, local.employeeId));
    await succeeds(third.id, manager);
  });

  it('cannot undo password changes', async () => {
    const made = await account('staff');
    const reset = await op(admin, 'POST', `/api/users/${made.userId}/reset-password`, { newPassword: PASSWORD + 'x' });
    await refused(reset.id, '不保存舊密碼', 400);
    const token = (await (await login(made.email, PASSWORD + 'x')).json()).data.token;
    const marker = randomUUID();
    expect((await authRequest('/api/auth/change-password', { token, method: 'POST', headers: { 'User-Agent': marker },
      body: JSON.stringify({ currentPassword: PASSWORD + 'x', newPassword: PASSWORD + 'y' }) })).status).toBe(200);
    const [row] = await db.select().from(auditLogs).where(eq(auditLogs.userAgent, marker));
    await refused(row.operationId!, '不保存舊密碼', 400);
  });
});

describe('employees', () => {
  const create = (token = admin) => op(token, 'POST', '/api/employees',
    { fullName: '新進員工', branchId, jobTitleId: lowTitle, employmentType: 'FULL_TIME' });

  it('deletes a new employee only while nothing uses it, admins only', async () => {
    const plain = await create();
    await succeeds(plain.id);
    expect(await employee(plain.data.id)).toBeUndefined();

    const linked = await create();
    await op(admin, 'POST', '/api/users', { email: newEmail(), password: PASSWORD, role: 'staff', employeeId: linked.data.id });
    await refused(linked.id, '已建立登入帳號');

    const used = await create();
    const [shift] = await db.insert(shiftSchedules).values({ name: '早班', branchId, startTime: '09:00', endTime: '17:00', tenantId }).returning();
    await db.insert(employeeShifts).values({ employeeId: used.data.id, shiftScheduleId: shift.id, effectiveDate: today, tenantId });
    await refused(used.id, '已被其他紀錄使用');
    expect(await employee(used.data.id)).toBeDefined();

    const byManager = await create(manager);
    await refused(byManager.id, '需由管理員', 403, manager);
  });

  it('restores an edit and refuses later edits, closed payroll and self pay', async () => {
    const id = await person();
    const edit = await op(admin, 'PATCH', '/api/employees/' + id, { fullName: '改名後', basicSalary: 45000, jobTitleId: managerTitle });
    await succeeds(edit.id);
    expect(await employee(id)).toMatchObject({ basicSalary: '30000.00', jobTitleId: lowTitle });

    const again = await op(admin, 'PATCH', '/api/employees/' + id, { basicSalary: 46000 });
    await op(admin, 'PATCH', '/api/employees/' + id, { basicSalary: 47000 });
    await refused(again.id, '又被變更');

    const closed = await person();
    const raise = await op(admin, 'PATCH', '/api/employees/' + closed, { basicSalary: 50000 });
    const phone = await op(admin, 'PATCH', '/api/employees/' + closed, { phone: '0900000000' });
    await slip(closed);
    await refused(raise.id, '薪資單已核准');
    await succeeds(phone.id);
    expect((await employee(closed)).basicSalary).toBe('50000.00');

    const mine = await op(boss.token, 'PATCH', '/api/employees/' + TEST_EMPLOYEE_ID, { basicSalary: 90000 });
    await refused(mine.id, '不可修改自己的薪資', 403);
  });

  it('follows the edit rules for a manager', async () => {
    const id = await person();
    const own = await op(manager, 'PATCH', '/api/employees/' + id, { basicSalary: 33000 });
    await succeeds(own.id, manager);
    expect((await employee(id)).basicSalary).toBe('30000.00');

    const demoted = await person(highTitle);
    const byAdmin = await op(admin, 'PATCH', '/api/employees/' + demoted, { jobTitleId: lowTitle });
    await refused(byAdmin.id, '只能建立較低職級', 403, manager);

    const raised = await person();
    const rename = await op(admin, 'PATCH', '/api/employees/' + raised, { fullName: '高階人員' });
    await db.update(employees).set({ jobTitleId: highTitle }).where(eq(employees.id, raised));
    await refused(rename.id, '只能修改較低職級', 403, manager);
  });

  it('reverses an archive, enabling only the login it disabled', async () => {
    const active = await account('staff');
    const archived = await op(admin, 'DELETE', '/api/employees/' + active.employeeId);
    await refused(archived.id, '需由管理員', 403, manager);
    await succeeds(archived.id);
    expect(await employee(active.employeeId)).toMatchObject({ status: 'ACTIVE', resignDate: null });
    expect((await user(active.userId)).isActive).toBe(true);

    const disabled = await account('staff');
    await db.update(users).set({ isActive: false }).where(eq(users.id, disabled.userId));
    const second = await op(admin, 'DELETE', '/api/employees/' + disabled.employeeId);
    await succeeds(second.id);
    expect((await employee(disabled.employeeId)).status).toBe('ACTIVE');
    expect((await user(disabled.userId)).isActive).toBe(false);
  });

  it('refuses to reverse an archive after a later edit or closed payroll', async () => {
    const edited = await account('staff');
    const first = await op(admin, 'DELETE', '/api/employees/' + edited.employeeId);
    await op(admin, 'PATCH', '/api/employees/' + edited.employeeId, { status: 'ACTIVE' });
    await refused(first.id, '又被變更');

    const paid = await account('staff');
    const second = await op(admin, 'DELETE', '/api/employees/' + paid.employeeId);
    await slip(paid.employeeId);
    await refused(second.id, '薪資單已核准');
    expect((await employee(paid.employeeId)).status).toBe('RESIGNED');
    expect((await user(paid.userId)).isActive).toBe(false);
  });
});

describe('job titles', () => {
  const create = (token = admin) => op(token, 'POST', '/api/job-titles', { name: '新職稱', code: 'N' + randomUUID().slice(0, 8), level: 20 });

  it('undoes create, edit and delete', async () => {
    const made = await create(manager);
    await succeeds(made.id, manager);
    expect(await jobTitle(made.data.id)).toBeUndefined();

    const kept = await create();
    const edit = await op(manager, 'PATCH', '/api/job-titles/' + kept.data.id, { name: '改名', permissionsConfig: { members: { read: true } } });
    await succeeds(edit.id, manager);
    expect(await jobTitle(kept.data.id)).toMatchObject({ name: '新職稱', permissionsConfig: {} });

    const gone = await op(manager, 'DELETE', '/api/job-titles/' + kept.data.id);
    await succeeds(gone.id, manager);
    expect(await jobTitle(kept.data.id)).toMatchObject({ name: '新職稱', level: 20 });
  });

  it('refuses a used or re-edited title and one above the manager', async () => {
    const used = await create();
    await person(used.data.id);
    await refused(used.id, '已被其他紀錄使用');

    const twice = await create();
    const first = await op(admin, 'PATCH', '/api/job-titles/' + twice.data.id, { name: '一' });
    await op(admin, 'PATCH', '/api/job-titles/' + twice.data.id, { name: '二' });
    await refused(first.id, '又被變更');
    await refused(twice.id, '建立後已被修改');

    const high = await op(admin, 'POST', '/api/job-titles', { name: '高階', code: 'H' + randomUUID().slice(0, 8), level: 80 });
    await refused(high.id, '權限高於自己', 403, manager);
    const lowered = await op(admin, 'PATCH', '/api/job-titles/' + high.data.id, { level: 20 });
    await refused(lowered.id, '權限高於自己', 403, manager);
    const raised = await op(admin, 'PATCH', '/api/job-titles/' + high.data.id, { level: 85 });
    await refused(raised.id, '權限高於自己', 403, manager);
    const removed = await op(admin, 'DELETE', '/api/job-titles/' + high.data.id);
    await refused(removed.id, '權限高於自己', 403, manager);
    expect(await jobTitle(high.data.id)).toBeUndefined();
  });
});

describe('promotions', () => {
  const promote = (employeeId: string, extra: object, token = admin) => op(token, 'POST', '/api/payroll/promotions',
    { employee_id: employeeId, type: 'PROMOTION', effective_date: today, ...extra });
  const records = (employeeId: string) => db.select().from(promotionRecords).where(eq(promotionRecords.employeeId, employeeId));
  const runCron = async (employeeId: string) => {
    await db.update(promotionRecords).set({ effectiveDate: today }).where(eq(promotionRecords.employeeId, employeeId));
    await runAsSystem('cron:promotions', () => applyDuePromotions(employeeId));
    const rows = await db.select().from(auditLogs).where(and(eq(auditLogs.resourceType, 'promotion_records'), eq(auditLogs.actorType, 'system'),
      inArray(auditLogs.resourceId, (await records(employeeId)).map(record => record.id))));
    return rows[0].operationId!;
  };

  it('returns title and salary and removes the record', async () => {
    const id = await person();
    const done = await promote(id, { to_job_title_id: managerTitle, new_base_salary: 42000 });
    await slip(id, month, 'PENDING');
    await succeeds(done.id);
    expect(await employee(id)).toMatchObject({ jobTitleId: lowTitle, basicSalary: '30000.00' });
    expect(await records(id)).toHaveLength(0);
  });

  it('only removes a record that was never applied', async () => {
    const id = await person();
    const planned = await promote(id, { effective_date: addDays(today, 40), new_base_salary: 42000 });
    await succeeds(planned.id);
    expect(await records(id)).toHaveLength(0);
    expect((await employee(id)).basicSalary).toBe('30000.00');
  });

  it('refuses after payroll, a later promotion, a later edit, on oneself and to a manager', async () => {
    const paid = await person();
    const first = await promote(paid, { new_base_salary: 42000 });
    await slip(paid);
    await refused(first.id, '薪資單已核准');

    const twice = await person();
    const older = await promote(twice, { new_base_salary: 42000 });
    await promote(twice, { new_base_salary: 43000 });
    await refused(older.id, '之後又有其他升遷');

    const edited = await person();
    const done = await promote(edited, { new_base_salary: 42000 });
    await op(admin, 'PATCH', '/api/employees/' + edited, { basicSalary: 44000 });
    await refused(done.id, '又被修改');
    expect(await records(edited)).toHaveLength(1);
    expect((await employee(edited)).basicSalary).toBe('44000.00');

    const mine = await promote(TEST_EMPLOYEE_ID, { effective_date: addDays(today, 40), new_base_salary: 99000 }, boss.token);
    await refused(mine.id, '不可修改自己的薪資', 403);
    // Refused to a manager for who they are, not for the state of the record: the admin could still undo this one.
    const clean = await person();
    const open = await promote(clean, { effective_date: addDays(today, 40), new_base_salary: 42000 });
    expect((await preview(open.id)).revertible).toBe(true);
    expect((await revert(open.id, manager)).status).toBe(404);
    expect(await records(clean)).toHaveLength(1);
  });

  it('undoes a promotion the daily job applied, from either operation', async () => {
    const byJob = await person();
    await promote(byJob, { effective_date: addDays(today, 3), to_job_title_id: managerTitle, new_base_salary: 42000 });
    const job = await runCron(byJob);
    await succeeds(job);
    expect(await employee(byJob)).toMatchObject({ jobTitleId: lowTitle, basicSalary: '30000.00' });
    expect(await records(byJob)).toHaveLength(0);

    const byRequest = await person();
    const planned = await promote(byRequest, { effective_date: addDays(today, 3), new_base_salary: 42000 });
    const later = await runCron(byRequest);
    await succeeds(planned.id);
    expect((await employee(byRequest)).basicSalary).toBe('30000.00');
    await refused(later, '升遷紀錄已不存在');
  });

  it('refuses a request that also applied an earlier pending record', async () => {
    const id = await person();
    await db.insert(promotionRecords).values({ employeeId: id, tenantId, type: 'PROMOTION', effectiveDate: addDays(today, -3), newBaseSalary: '40000' });
    const done = await promote(id, { new_base_salary: 42000 });
    await refused(done.id, '同時套用了先前排定');
    expect((await employee(id)).basicSalary).toBe('42000.00');
    expect(await records(id)).toHaveLength(2);
  });
});

it('leaves the fixture admin intact', async () => {
  expect(await user(TEST_USER_ID)).toMatchObject({ role: 'admin', isActive: true });
});
