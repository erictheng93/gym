import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { and, eq, inArray } from 'drizzle-orm';
import { branches, db, employees, issueReports, issueStatusLogs, jobTitles, notifications, users } from '../src/db/index.js';
import { pushService } from '../src/services/push.js';
import { cleanupTestFixtures, createAuthClient, createTestFixtures, getAuthToken, memberAuthRequest,
  TEST_BRANCH_ID, TEST_BRANCH_B_ID, TEST_EMPLOYEE_ID, TEST_EMPLOYEE_B_ID, TEST_JOB_TITLE_ID, TEST_MEMBER_ID, TEST_MEMBER_B_ID, TEST_TENANT_ID,
  TEST_USER_ID } from './helpers.js';

const OTHER_BRANCH_ID = '00000000-0000-4000-8000-0000000000c1';
const COACH_TITLE_ID = '00000000-0000-4000-8000-0000000000c2';
const STAFF_IDS = { other: '00000000-0000-4000-8000-0000000000c3', resigned: '00000000-0000-4000-8000-0000000000c4',
  coach: '00000000-0000-4000-8000-0000000000c5', valid: '00000000-0000-4000-8000-0000000000c6' };
const path = '/api/issue-reports';
let api: ReturnType<typeof createAuthClient>;
let ownId: string;
let otherId: string;
let foreignId: string;
const setRole = (role: 'staff' | 'manager' | 'admin') => db.update(users).set({ role }).where(eq(users.id, TEST_USER_ID));
const memberNotices = () => db.select().from(notifications)
  .where(and(eq(notifications.referenceId, ownId), eq(notifications.targetMemberId, TEST_MEMBER_ID)));

beforeAll(async () => {
  await createTestFixtures();
  await db.insert(branches).values({ id: OTHER_BRANCH_ID, name: '第二分店', code: 'TST002', type: 'BRANCH', tenantId: TEST_TENANT_ID, status: 'published' })
    .onConflictDoNothing();
  await db.insert(jobTitles).values({ id: COACH_TITLE_ID, name: '教練', code: 'COACH', tenantId: TEST_TENANT_ID }).onConflictDoNothing();
  const staff = { jobTitleId: TEST_JOB_TITLE_ID, branchId: TEST_BRANCH_ID, status: 'ACTIVE' as const, employmentType: 'FULL_TIME' as const,
    hireDate: '2030-01-01', tenantId: TEST_TENANT_ID };
  await db.insert(employees).values([
    { ...staff, id: STAFF_IDS.other, employeeCode: 'ISS01', fullName: '他店員工', branchId: OTHER_BRANCH_ID },
    { ...staff, id: STAFF_IDS.resigned, employeeCode: 'ISS02', fullName: '離職員工', status: 'RESIGNED' },
    { ...staff, id: STAFF_IDS.coach, employeeCode: 'ISS03', fullName: '本店教練', jobTitleId: COACH_TITLE_ID },
    { ...staff, id: STAFF_IDS.valid, employeeCode: 'ISS04', fullName: '本店櫃台' },
  ]).onConflictDoNothing();
  api = createAuthClient(await getAuthToken());
  const base = { memberId: TEST_MEMBER_ID, type: 'EQUIPMENT' as const, content: '跑步機螢幕沒有反應，請協助處理' };
  const rows = await db.insert(issueReports).values([
    { ...base, branchId: TEST_BRANCH_ID, title: '本店跑步機' },
    { ...base, branchId: OTHER_BRANCH_ID, title: '他店跑步機' },
    { ...base, memberId: TEST_MEMBER_B_ID, branchId: TEST_BRANCH_B_ID, title: '他館跑步機' },
  ]).returning({ id: issueReports.id });
  ownId = rows[0]!.id;
  otherId = rows[1]!.id;
  foreignId = rows[2]!.id;
});
beforeEach(async () => {
  vi.restoreAllMocks();
  await db.delete(notifications).where(eq(notifications.referenceId, ownId));
  await db.delete(issueStatusLogs).where(eq(issueStatusLogs.issueId, ownId));
  await db.update(issueReports).set({ status: 'SUBMITTED', assignedTo: null, resolvedAt: null }).where(eq(issueReports.id, ownId));
  await db.insert(issueStatusLogs).values({ issueId: ownId, fromStatus: null, toStatus: 'SUBMITTED', note: '問題已提交' });
});
afterAll(async () => {
  await db.delete(notifications).where(inArray(notifications.referenceId, [ownId, otherId, foreignId]));
  await db.delete(issueReports).where(inArray(issueReports.id, [ownId, otherId, foreignId]));
  await db.delete(employees).where(inArray(employees.id, Object.values(STAFF_IDS)));
  await db.delete(jobTitles).where(eq(jobTitles.id, COACH_TITLE_ID));
  await db.delete(branches).where(eq(branches.id, OTHER_BRANCH_ID));
  await setRole('admin');
  await cleanupTestFixtures();
});

it('lists only the manager\'s branch, filters by status and refuses the front desk', async () => {
  await setRole('staff');
  expect((await api.get(path)).status).toBe(403);
  expect((await api.get(`${path}/${ownId}`)).status).toBe(403);
  expect((await api.patch(`${path}/${ownId}`, { reply: '你好' })).status).toBe(403);

  await setRole('manager');
  const list = await (await api.get(`${path}?status=SUBMITTED`)).json();
  expect(list.data.map((r: { id: string }) => r.id)).toEqual([ownId]);
  expect(list.data[0]).toMatchObject({ title: '本店跑步機', status: 'SUBMITTED', member: { id: TEST_MEMBER_ID }, branch: { id: TEST_BRANCH_ID } });
  expect(list.data[0].member.memberCode).toBeTruthy();
  expect(list.pagination).toMatchObject({ total: 1, page: 1 });
  expect((await (await api.get(`${path}?status=RESOLVED`)).json()).data).toEqual([]);

  await setRole('admin');
  const all = await (await api.get(`${path}?branchId=${OTHER_BRANCH_ID}`)).json();
  expect(all.data.map((r: { id: string }) => r.id)).toEqual([otherId]);
});

it('hides another branch\'s report from the detail and the update', async () => {
  await setRole('manager');
  expect((await api.get(`${path}/${otherId}`)).status).toBe(404);
  expect((await api.patch(`${path}/${otherId}`, { status: 'IN_PROGRESS' })).status).toBe(404);
  const [row] = await db.select({ status: issueReports.status }).from(issueReports).where(eq(issueReports.id, otherId));
  expect(row!.status).toBe('SUBMITTED');
});

it('records a status change in the history and notifies the member', async () => {
  await setRole('manager');
  const push = vi.spyOn(pushService, 'sendToMember').mockResolvedValue(1);
  const res = await api.patch(`${path}/${ownId}`, { status: 'IN_PROGRESS' });
  expect(res.status).toBe(200);
  const detail = await (await api.get(`${path}/${ownId}`)).json();
  expect(detail.data.statusHistory.map((h: { toStatus: string }) => h.toStatus)).toEqual(['SUBMITTED', 'IN_PROGRESS']);
  expect(await memberNotices()).toEqual([expect.objectContaining({
    notificationType: 'issue_updated', title: '問題回報有新進度', message: '狀態已更新為處理中', referenceType: 'issue_report', tenantId: TEST_TENANT_ID,
  })]);
  expect(push).toHaveBeenCalledWith(TEST_MEMBER_ID, expect.objectContaining({ title: '問題回報有新進度' }));
});

it('writes a reply into the history the member reads, without changing the status', async () => {
  await setRole('manager');
  await db.update(issueReports).set({ status: 'IN_PROGRESS' }).where(eq(issueReports.id, ownId));
  vi.spyOn(pushService, 'sendToMember').mockRejectedValue(new Error('push down'));
  const res = await api.patch(`${path}/${ownId}`, { reply: '已請廠商維修' });
  expect(res.status).toBe(200);
  const [row] = await db.select({ status: issueReports.status }).from(issueReports).where(eq(issueReports.id, ownId));
  expect(row!.status).toBe('IN_PROGRESS');
  expect((await memberNotices()).map(n => n.message)).toContain('已請廠商維修');
  const member = await (await memberAuthRequest(`/api/member/issues/${ownId}`)).json();
  expect(member.data.issue.statusHistory.at(-1)).toMatchObject({ fromStatus: 'IN_PROGRESS', toStatus: 'IN_PROGRESS', note: '已請廠商維修' });
});

it('uses the reply as the note of a status change sent with it', async () => {
  await setRole('manager');
  await db.update(issueReports).set({ status: 'IN_PROGRESS' }).where(eq(issueReports.id, ownId));
  await db.insert(issueStatusLogs).values({ issueId: ownId, fromStatus: 'SUBMITTED', toStatus: 'IN_PROGRESS', note: '處理中' });
  vi.spyOn(pushService, 'sendToMember').mockResolvedValue(1);
  expect((await api.patch(`${path}/${ownId}`, { status: 'RESOLVED', reply: '已修好' })).status).toBe(200);
  const history = (await (await api.get(`${path}/${ownId}`)).json()).data.statusHistory;
  expect(history.at(-1)).toMatchObject({ fromStatus: 'IN_PROGRESS', toStatus: 'RESOLVED', note: '已修好' });
  expect(history).toHaveLength(3);
});

it('does not notify the member when only the assignee changes', async () => {
  await setRole('manager');
  const before = (await memberNotices()).length;
  const push = vi.spyOn(pushService, 'sendToMember').mockResolvedValue(1);
  const res = await api.patch(`${path}/${ownId}`, { assignedTo: TEST_EMPLOYEE_ID });
  expect(res.status).toBe(200);
  expect((await memberNotices()).length).toBe(before);
  expect(push).not.toHaveBeenCalled();
  expect((await (await api.get(`${path}/${ownId}`)).json()).data.assignedTo).toMatchObject({ id: TEST_EMPLOYEE_ID });
});

it('never shows or changes another gym\'s report, even to an admin', async () => {
  const all = await (await api.get(`${path}?limit=100`)).json();
  expect(all.data.map((r: { id: string }) => r.id)).toContain(ownId);
  expect(all.data.map((r: { id: string }) => r.id)).not.toContain(foreignId);
  expect((await (await api.get(`${path}?branchId=${TEST_BRANCH_B_ID}`)).json()).data).toEqual([]);
  expect((await api.get(`${path}/${foreignId}`)).status).toBe(404);
  expect((await api.patch(`${path}/${foreignId}`, { status: 'IN_PROGRESS' })).status).toBe(404);
  const [row] = await db.select({ status: issueReports.status }).from(issueReports).where(eq(issueReports.id, foreignId));
  expect(row!.status).toBe('SUBMITTED');
});

it('rejects an empty or too long reply', async () => {
  await setRole('manager');
  expect((await api.patch(`${path}/${ownId}`, { reply: '' })).status).toBe(400);
  expect((await api.patch(`${path}/${ownId}`, { reply: 'x'.repeat(2001) })).status).toBe(400);
});

it('assigns only an active, non-coach employee of the manager\'s branch', async () => {
  await setRole('manager');
  for (const bad of [STAFF_IDS.other, STAFF_IDS.resigned, STAFF_IDS.coach, TEST_EMPLOYEE_B_ID]) {
    const res = await api.patch(`${path}/${ownId}`, { assignedTo: bad });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('無效的處理人員');
  }
  expect((await api.patch(`${path}/${ownId}`, { assignedTo: STAFF_IDS.valid })).status).toBe(200);
  const [row] = await db.select({ assignedTo: issueReports.assignedTo }).from(issueReports).where(eq(issueReports.id, ownId));
  expect(row!.assignedTo).toBe(STAFF_IDS.valid);
});

it('clears resolvedAt on reopen, keeps it when closing, and refuses to leave CLOSED', async () => {
  await setRole('manager');
  await db.update(issueReports).set({ status: 'RESOLVED', resolvedAt: new Date() }).where(eq(issueReports.id, ownId));
  vi.spyOn(pushService, 'sendToMember').mockResolvedValue(1);
  const read = async () => (await db.select().from(issueReports).where(eq(issueReports.id, ownId)))[0]!;
  expect((await read()).resolvedAt).not.toBeNull();
  expect((await api.patch(`${path}/${ownId}`, { status: 'IN_PROGRESS' })).status).toBe(200);
  expect(await read()).toMatchObject({ status: 'IN_PROGRESS', resolvedAt: null });
  expect((await api.patch(`${path}/${ownId}`, { status: 'RESOLVED' })).status).toBe(200);
  const resolvedAt = (await read()).resolvedAt;
  expect(resolvedAt).not.toBeNull();
  expect((await api.patch(`${path}/${ownId}`, { status: 'CLOSED' })).status).toBe(200);
  expect(await read()).toMatchObject({ status: 'CLOSED', resolvedAt });

  const before = await read();
  const res = await api.patch(`${path}/${ownId}`, { status: 'SUBMITTED' });
  expect(res.status).toBe(400);
  expect((await res.json()).error).toBe('已關閉的問題回報無法變更狀態');
  expect(await read()).toEqual(before);
  expect((await api.patch(`${path}/${ownId}`, { status: 'CLOSED', reply: '已結案' })).status).toBe(200);
});

it('refuses a move the transition table does not allow', async () => {
  await setRole('manager');
  await db.update(issueReports).set({ status: 'IN_PROGRESS' }).where(eq(issueReports.id, ownId));
  const res = await api.patch(`${path}/${ownId}`, { status: 'SUBMITTED' });
  expect(res.status).toBe(400);
  expect((await res.json()).error).toBe('無法從處理中改為已提交');
});
