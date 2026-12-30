import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { branches, contracts, db, members, notifications, ptSessions, tenants } from '../src/db/index.js';
import { generateMemberTokens } from '../src/services/member-jwt.js';
import { pushService } from '../src/services/push.js';
import { addDays, localToday } from '../src/utils/report-dates.js';
import { memberAuthRequest, createCoachTestFixtures, cleanupCoachTestFixtures, TEST_COACH_EMPLOYEE_ID as coachId,
  TEST_CONTRACT_ID, TEST_COUNT_PLAN_ID, TEST_BRANCH_ID as branchId, TEST_TENANT_ID as tenantId, TEST_MEMBER_ID } from './helpers.js';

const date = addDays(localToday(), 2);
const groupId = crypto.randomUUID();
const slot = { tenantId, branchId, coachId, groupId, groupSize: 2, sessionDate: date,
  startTime: '09:00', endTime: '10:00', bookedBy: 'MEMBER' as const };
const phone = '0912345678';
const path = '/api/member/pt/groups/' + groupId;
const invite = (target = phone, token = sender) => memberAuthRequest(path + '/invite',
  { method: 'POST', token, body: JSON.stringify({ phone: target }) });
const list = async () => (await (await memberAuthRequest('/api/member/pt/invites')).json()).data;
const notices = () => db.select().from(notifications).where(eq(notifications.notificationType, 'pt_invited'));
let sender: string;
let memberId: string;

beforeEach(async () => {
  await createCoachTestFixtures();
  vi.spyOn(pushService, 'sendToMember').mockResolvedValue(1);
  memberId = crypto.randomUUID();
  const memberCode = 'PTI';
  sender = generateMemberTokens({ id: memberId, memberCode, branchId, tenantId }).accessToken;
  await db.insert(members).values({ tenantId, branchId, memberCode, id: memberId, fullName: '王小明', phone: '0911111234', joinDate: localToday() });
  const contractId = crypto.randomUUID();
  await db.insert(contracts).values({ id: contractId, tenantId, branchId, memberId, contractNo: memberCode, status: 'ACTIVE',
    planId: TEST_COUNT_PLAN_ID, remainingCounts: 5, soldCounts: 5, totalAmount: '900',
    startDate: localToday(), endDate: date, originalEndDate: date });
  await db.update(contracts).set({ planId: TEST_COUNT_PLAN_ID, remainingCounts: 5 }).where(eq(contracts.id, TEST_CONTRACT_ID));
  await db.insert(ptSessions).values({ ...slot, memberId, contractId });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await db.delete(ptSessions).where(eq(ptSessions.tenantId, tenantId));
  await cleanupCoachTestFixtures();
});

it('masks the sender, hides phone membership and never duplicates invitations', async () => {
  const accepted = { success: true, message: '若對方是本館會員，會收到通知' };
  const send = async (number: string) => {
    const res = await invite(number);
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual(accepted);
  };
  for (const number of ['0911111234', '0999888777', '0922229999']) await send(number);
  await db.update(members).set({ status: 'SUSPENDED' }).where(eq(members.id, TEST_MEMBER_ID));
  await send(phone);
  const other = crypto.randomUUID();
  await db.insert(branches).values({ id: other, tenantId, name: '分店', code: 'PTI2', type: 'BRANCH' });
  await db.update(members).set({ status: 'ACTIVE', branchId: other }).where(eq(members.id, TEST_MEMBER_ID));
  await send(phone);
  expect(await notices()).toHaveLength(0);
  await db.update(members).set({ branchId }).where(eq(members.id, TEST_MEMBER_ID));
  await Promise.all([send('+886 912-345-678'), send('0912 345 678')]);
  await send(phone);
  const rows = await notices();
  expect(rows).toMatchObject([{ targetMemberId: TEST_MEMBER_ID, referenceType: 'pt_group', referenceId: groupId,
    expiresAt: new Date(date + 'T09:00:00+08:00') }]);
  const text = rows[0]!.message!;
  for (const value of ['王○明', date, '09:00']) expect(text).toContain(value);
  for (const value of ['王小明', phone, '0911111234']) expect(text).not.toContain(value);
  expect(pushService.sendToMember).toHaveBeenCalledExactlyOnceWith(TEST_MEMBER_ID,
    expect.objectContaining({ body: text, data: { url: '/bookings?join=' + groupId } }));
});

it('limits invitations to participants, ten per hour, and rejects started or full lessons', async () => {
  expect((await invite(phone, '')).status).toBe(404);
  await db.update(ptSessions).set({ sessionDate: addDays(localToday(), -1) }).where(eq(ptSessions.groupId, groupId));
  expect((await (await invite()).json()).code).toBe('GROUP_STARTED');
  await db.update(ptSessions).set({ sessionDate: date }).where(eq(ptSessions.groupId, groupId));
  await db.insert(ptSessions).values({ ...slot, memberId: TEST_MEMBER_ID, contractId: TEST_CONTRACT_ID });
  expect((await (await invite()).json()).code).toBe('GROUP_FULL');
  await db.delete(ptSessions).where(eq(ptSessions.memberId, TEST_MEMBER_ID));
  for (let i = 0; i < 8; i++) expect((await invite()).status).toBe(202);
  expect((await invite()).status).toBe(429);
});

it('lists only open invitations and tells the sender once when a partner joins', async () => {
  expect((await invite()).status).toBe(202);
  expect(await list()).toEqual([{ groupId, coachName: 'Test Coach', sessionDate: date, startTime: expect.stringMatching(/^09:00/) }]);
  const update = async (patch: Partial<typeof ptSessions.$inferInsert>) =>
    db.update(ptSessions).set(patch).where(eq(ptSessions.groupId, groupId));
  await update({ status: 'CANCELLED' });
  expect(await list()).toEqual([]);
  await update({ status: 'BOOKED', sessionDate: addDays(localToday(), -1) });
  expect(await list()).toEqual([]);
  await update({ sessionDate: date });
  const [third] = await db.insert(members).values({ tenantId, branchId, memberCode: 'PTI3',
    fullName: '第三人', phone: '0911113333', joinDate: localToday() }).returning();
  const [pass] = await db.insert(contracts).values({ tenantId, branchId, memberId: third!.id, contractNo: 'PTI3',
    status: 'ACTIVE', planId: TEST_COUNT_PLAN_ID, totalAmount: '900', startDate: localToday(), endDate: date, originalEndDate: date }).returning();
  await db.insert(ptSessions).values({ ...slot, memberId: third!.id, contractId: pass!.id });
  expect(await list()).toEqual([]);
  await db.delete(ptSessions).where(eq(ptSessions.memberId, third!.id));
  expect((await memberAuthRequest(path, { method: 'POST', body: '{}' })).status).toBe(201);
  expect(await list()).toEqual([]);
  await update({ groupSize: 3 });
  expect(await list()).toEqual([]);
  await db.delete(notifications).where(eq(notifications.referenceId, groupId));
  expect((await invite()).status).toBe(202);
  expect(await notices()).toHaveLength(0);
  const alerts = await db.select().from(notifications).where(eq(notifications.targetMemberId, memberId));
  expect(alerts).toMatchObject([{ message: expect.stringContaining('夥伴已加入，目前 2／2 人') }]);
  expect(alerts[0]!.message).not.toContain('Test Member');
});

it.each(['push', 'booking', 'quiet', 'tenant'])('keeps the in-app invite when %s settings prevent push', async mode => {
  const time = new Date().toLocaleTimeString('en-GB', { timeZone: 'Asia/Taipei', hour: '2-digit', minute: '2-digit' });
  const prefs = { channels: { push: mode !== 'push' }, types: { booking_confirmation: mode !== 'booking' },
    quietHours: { enabled: mode === 'quiet', start: time < '12:00' ? '23:00' : '12:00', end: time < '12:00' ? '12:00' : '09:00' } };
  await db.update(members).set({ notificationPreferences: prefs }).where(eq(members.id, TEST_MEMBER_ID));
  if (mode === 'tenant') await db.update(tenants).set({ settings: { system: { notificationSettings: { pushEnabled: false } } } }).where(eq(tenants.id, tenantId));
  expect((await invite()).status).toBe(202);
  expect(await notices()).toHaveLength(1);
  expect(pushService.sendToMember).not.toHaveBeenCalled();
});

it('commits the notice before sending and does not await a failed push', async () => {
  let rejectPush!: (error: Error) => void;
  vi.mocked(pushService.sendToMember).mockReturnValue(new Promise<number>((_, reject) => { rejectPush = reject; }));
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  expect((await invite()).status).toBe(202);
  expect(await notices()).toHaveLength(1);
  rejectPush(new Error('unavailable'));
  await vi.waitFor(() => expect(log).toHaveBeenCalled());
});
