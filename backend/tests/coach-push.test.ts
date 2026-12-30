import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { and, eq } from 'drizzle-orm';
import app from '../src/app.js';
import { db, contracts, notifications, pushSubscriptions, tenants } from '../src/db/index.js';
import { runMemberReminders } from '../src/cron/reminders.js';
import { addDays, localToday } from '../src/utils/report-dates.js';
import { pushService } from '../src/services/push.js';
import { authRequest, cleanupCoachTestFixtures, createCoachTestFixtures, getCoachToken, memberAuthRequest,
  TEST_CONTRACT_ID, TEST_BRANCH_ID, TEST_COACH_EMPLOYEE_ID, TEST_COACH_USER_ID, TEST_TENANT_ID } from './helpers.js';

beforeAll(createCoachTestFixtures);
afterAll(async () => {
  await db.delete(pushSubscriptions).where(eq(pushSubscriptions.userId, TEST_COACH_USER_ID));
  await db.delete(notifications).where(eq(notifications.targetEmployeeId, TEST_COACH_EMPLOYEE_ID));
  await cleanupCoachTestFixtures();
});

it('registers the coach device, delivers directed notices and respects tenant settings and unsubscribe', async () => {
  const token = await getCoachToken();
  const endpoint = 'https://fcm.googleapis.com/fcm/send/coach-test';
  const path = '/api/coach/notifications/push';
  const headers = { 'X-Coach-Token': token, 'Content-Type': 'application/json' };
  const status = async () => (await app.request(path + '/status', { method: 'POST', headers, body: JSON.stringify({ endpoint }) })).json();
  const [original] = await db.select().from(tenants).where(eq(tenants.id, TEST_TENANT_ID));
  const spy = vi.spyOn(pushService, 'sendToUser').mockResolvedValue(1);
  try {
    const response = await app.request(path + '/subscribe', {
      method: 'POST', headers, body: JSON.stringify({ endpoint, keys: { auth: 'test', p256dh: 'test' } }),
    });
    expect(response.status).toBe(200);
    expect(await status()).toEqual({ active: true });
    expect(await (await memberAuthRequest('/api/member/push/status', { method: 'POST', body: JSON.stringify({ endpoint }) })).json()).toEqual({ active: false });
    const notice = { targetEmployeeId: TEST_COACH_EMPLOYEE_ID, branchId: TEST_BRANCH_ID, title: '教練通知', message: '請查看通知', notificationType: 'coach_notice' };
    const send = () => authRequest('/api/notifications', { method: 'POST', body: JSON.stringify(notice) });
    expect((await send()).status).toBe(201);
    expect(spy).toHaveBeenCalledWith(TEST_COACH_USER_ID, { title: notice.title, body: notice.message, data: { url: '/account/notifications' } });
    await db.update(tenants).set({ settings: { system: { notificationSettings: { pushEnabled: false } } } }).where(eq(tenants.id, TEST_TENANT_ID));
    expect((await send()).status).toBe(201);
    expect(spy).toHaveBeenCalledTimes(1);
    expect((await app.request(path + '/unsubscribe?endpoint=' + encodeURIComponent(endpoint), { method: 'DELETE', headers })).status).toBe(200);
    expect(await status()).toEqual({ active: false });
    expect(await db.select().from(pushSubscriptions).where(and(eq(pushSubscriptions.endpoint, endpoint), eq(pushSubscriptions.userId, TEST_COACH_USER_ID)))).toHaveLength(0);
  } finally {
    spy.mockRestore();
    await db.update(tenants).set({ settings: original.settings }).where(eq(tenants.id, TEST_TENANT_ID));
  }
});

it('retries a coach expiry push per device while the inbox item remains readable', async () => {
  const token = await getCoachToken();
  const [contract] = await db.select().from(contracts).where(eq(contracts.id, TEST_CONTRACT_ID));
  const [tenant] = await db.select().from(tenants).where(eq(tenants.id, TEST_TENANT_ID));
  const [device] = await db.insert(pushSubscriptions).values({ userId: TEST_COACH_USER_ID, tenantId: TEST_TENANT_ID,
    endpoint: 'https://fcm.googleapis.com/fcm/send/expiry', p256dh: 'test', auth: 'test' }).returning();
  const deliver = vi.spyOn(pushService, 'sendStaffReminder').mockResolvedValueOnce(false).mockResolvedValue(true);
  try {
    await db.update(tenants).set({ settings: { system: { notificationSettings: { emailEnabled: false, contractExpiryDays: [9] } } } }).where(eq(tenants.id, TEST_TENANT_ID));
    await db.update(contracts).set({ status: 'ACTIVE', startDate: addDays(localToday(), -1), endDate: addDays(localToday(), 9) }).where(eq(contracts.id, contract.id));
    await runMemberReminders();
    const notices = await (await app.request('/api/coach/notifications', { headers: { 'X-Coach-Token': token } })).json();
    expect(notices.data).toEqual(expect.arrayContaining([expect.objectContaining({ title: '會籍即將到期 - 9 天' })]));
    await runMemberReminders();
    await runMemberReminders();
    expect(deliver).toHaveBeenCalledTimes(2);
    expect(deliver).toHaveBeenCalledWith(device.id, TEST_COACH_USER_ID, expect.objectContaining({ title: '會籍即將到期 - 9 天' }));
  } finally {
    deliver.mockRestore();
    await db.update(contracts).set({ status: contract.status, startDate: contract.startDate, endDate: contract.endDate }).where(eq(contracts.id, contract.id));
    await db.update(tenants).set({ settings: tenant.settings }).where(eq(tenants.id, tenant.id));
    await db.delete(notifications).where(eq(notifications.referenceId, contract.id));
    await db.delete(pushSubscriptions).where(eq(pushSubscriptions.id, device.id));
  }
});
