import { afterAll, beforeAll, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { db, attendances, makeupApprovalLogs, makeupRequests } from '../src/db/index.js';
import { addDays, localToday } from '../src/utils/report-dates.js';
import { authRequest, cleanupCoachTestFixtures, coachRequest, createCoachTestFixtures, getCoachToken,
  TEST_BRANCH_ID, TEST_COACH_EMPLOYEE_ID, TEST_EMPLOYEE_ID } from './helpers.js';

beforeAll(createCoachTestFixtures);
afterAll(cleanupCoachTestFixtures);

it('submits a personal coach correction through the regular review queue and updates the punch on approval', async () => {
  const token = await getCoachToken();
  const path = '/api/coach/me/makeup_requests';
  const body = { target_date: addDays(localToday(), -1), branch_id: TEST_BRANCH_ID, makeup_type: 'BOTH',
    requested_check_in: '09:00', requested_check_out: '19:00', reason: '漏打卡' };
  const submit = (employee_id: string) => coachRequest(path, { method: 'POST', token, body: JSON.stringify({ ...body, employee_id }) });
  expect((await submit(TEST_EMPLOYEE_ID)).status).toBe(403);
  const res = await submit(TEST_COACH_EMPLOYEE_ID);
  expect(res.status).toBe(201);
  const id = (await res.json()).data.id;
  try {
    const list = async () => (await (await coachRequest(path, { token })).json()).data;
    expect(await list()).toContainEqual(expect.objectContaining({ id, request_status: 'PENDING' }));
    const result = await authRequest('/api/makeup_requests/' + id, { method: 'PATCH', body: JSON.stringify({ action: 'APPROVE' }) });
    expect(result.status).toBe(200);
    expect(await list()).toContainEqual(expect.objectContaining({ id, request_status: 'APPROVED' }));
    const [row] = await db.select().from(attendances).where(eq(attendances.employeeId, TEST_COACH_EMPLOYEE_ID));
    expect(Number(row!.workHours)).toBe(10);
  } finally {
    await db.delete(attendances).where(eq(attendances.employeeId, TEST_COACH_EMPLOYEE_ID));
    await db.delete(makeupApprovalLogs).where(eq(makeupApprovalLogs.requestId, id));
    await db.delete(makeupRequests).where(eq(makeupRequests.id, id));
  }
});
