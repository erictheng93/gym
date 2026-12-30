import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import { db, leads, leadActivities, members } from '../src/db/index.js';
import {
  createTestFixtures,
  cleanupTestFixtures,
  authRequest,
  getAuthToken,
  TEST_BRANCH_ID,
  TEST_TENANT_ID,
  TEST_BRANCH_B_ID,
  TEST_EMPLOYEE_ID,
} from './helpers.js';
import { whileUncommitted } from './blocked-by.js';

// The pipeline stage is the API field `status` (leads.status). The convert handler used
// to check and set the legacy `lead_status` column instead, so a converted lead still
// showed its old stage and could be converted again into a second member.

const LEAD_ID = '00000000-0000-4000-8000-0000000000c1';
const STAGED_LEAD_ID = '00000000-0000-4000-8000-0000000000c2';

describe('POST /api/leads/:id/convert', () => {
  let token: string;
  const createdMemberIds: string[] = [];
  const convert = (id: string) => authRequest(`/api/leads/${id}/convert`, { method: 'POST', token });

  beforeAll(async () => {
    await createTestFixtures();
    token = await getAuthToken();
    await db.insert(leads).values([
      { id: LEAD_ID, fullName: 'Prospect A', phone: '0911000001', branchId: TEST_BRANCH_ID, status: 'TRIAL' },
      { id: STAGED_LEAD_ID, fullName: 'Prospect B', phone: '0911000002', branchId: TEST_BRANCH_ID, status: 'CONVERTED' },
    ]).onConflictDoNothing();
  });

  afterAll(async () => {
    await db.delete(leads).where(inArray(leads.id, [LEAD_ID, STAGED_LEAD_ID]));
    if (createdMemberIds.length) await db.delete(members).where(inArray(members.id, createdMemberIds));
    await cleanupTestFixtures();
  });

  it('logs an activity on a lead of this gym and writes nothing on another gym lead', async () => {
    const add = (id: string) => authRequest(`/api/leads/${id}/activities`, {
      method: 'POST', token, body: JSON.stringify({ type: 'CALL', content: '已電話聯繫' }),
    });
    const stored = (id: string) => db.select().from(leadActivities).where(eq(leadActivities.leadId, id));
    const [foreign] = await db.insert(leads).values({ fullName: 'Foreign', branchId: TEST_BRANCH_B_ID }).returning();
    try {
      expect((await add(LEAD_ID)).status).toBe(201);
      // converting this lead, in another test, logs an activity too
      expect(await stored(LEAD_ID)).toContainEqual(expect.objectContaining({
        activityType: 'CALL', content: '已電話聯繫', tenantId: TEST_TENANT_ID, createdBy: TEST_EMPLOYEE_ID }));
      expect((await add(foreign!.id)).status).toBe(404);
      expect(await stored(foreign!.id)).toEqual([]);
    } finally {
      await db.delete(leads).where(eq(leads.id, foreign!.id));
    }
  });

  it('answers 404, not 500, when the lead is deleted while the activity is being added', async () => {
    const [lead] = await db.insert(leads).values({ fullName: 'Deleted meanwhile', branchId: TEST_BRANCH_ID }).returning();
    const response = await whileUncommitted(
      tx => tx.delete(leads).where(eq(leads.id, lead!.id)),
      () => authRequest(`/api/leads/${lead!.id}/activities`, {
        method: 'POST', token, body: JSON.stringify({ type: 'CALL', content: '已電話聯繫' }),
      }),
    );
    expect(response.status).toBe(404);
  });

  it('rejects a two-digit lead phone on both create and edit', async () => {
    const create = await authRequest('/api/leads', {
      method: 'POST', token,
      body: JSON.stringify({ fullName: 'Invalid Phone', phone: '12', branchId: TEST_BRANCH_ID }),
    });
    expect(create.status).toBe(400);
    const edit = await authRequest(`/api/leads/${LEAD_ID}`, {
      method: 'PATCH', token, body: JSON.stringify({ phone: '12' }),
    });
    expect(edit.status).toBe(400);
  });

  it('exports selected leads and preserves the stage and source labels', async () => {
    const res = await authRequest(`/api/leads/export?ids=${LEAD_ID}`, { token });
    const csv = await res.text();
    expect(res.headers.get('content-type')).toContain('text/csv');
    expect(csv).toContain('Prospect A');
    expect(csv).toContain('體驗中');
    expect(csv).not.toContain('Prospect B');
  });

  it('moves the pipeline stage (`status`) to CONVERTED and links the new member', async () => {
    const [lead] = await db.insert(leads).values({
      fullName: 'Prospect C', phone: '0911000003', branchId: TEST_BRANCH_ID, status: 'TRIAL',
    }).returning();
    try {
      const res = await convert(lead.id);
      expect(res.status).toBe(200);
      const body = await res.json();
      createdMemberIds.push(body.data.member.id);

      expect(body.data.lead.status).toBe('CONVERTED');
      expect(body.data.member.fullName).toBe('Prospect C');
      // Decision 65: a converted lead is INACTIVE until a first contract is activated
      expect(body.data.member.status).toBe('INACTIVE');

      const [row] = await db.select().from(leads).where(eq(leads.id, lead.id));
      expect(row.status).toBe('CONVERTED');
      expect(row.convertedMemberId).toBe(body.data.member.id);
      expect(row.convertedAt).not.toBeNull();
      const [member] = await db.select({ status: members.status }).from(members).where(eq(members.id, body.data.member.id));
      expect(member!.status).toBe('INACTIVE');

      // The members list can filter by the new status
      const list = await authRequest('/api/members?status=INACTIVE&limit=100', { token });
      expect(list.status).toBe(200);
      expect((await list.json()).data.map((m: { id: string }) => m.id)).toContain(body.data.member.id);
    } finally {
      await db.delete(leads).where(eq(leads.id, lead.id));
    }
  });

  it('converts a lead without a phone', async () => {
    const [lead] = await db.insert(leads).values({ fullName: 'No phone', branchId: TEST_BRANCH_ID }).returning();
    try {
      const response = await convert(lead.id);
      expect(response.status).toBe(200);
      const { data } = await response.json();
      createdMemberIds.push(data.member.id);
      expect(data.member.phone).toBe('');
      expect(data.lead.convertedMemberId).toBe(data.member.id);
    } finally {
      await db.delete(leads).where(eq(leads.id, lead.id));
    }
  });

  it('refuses to convert the same lead twice (no second member)', async () => {
    const [lead] = await db.insert(leads).values({
      fullName: 'Prospect Twice', phone: '0911000004', branchId: TEST_BRANCH_ID, status: 'TRIAL',
    }).returning();
    try {
      const first = await convert(lead.id);
      expect(first.status).toBe(200);
      createdMemberIds.push((await first.json()).data.member.id);

      const before = await db.select({ id: members.id }).from(members).where(eq(members.phone, '0911000004'));

      const res = await convert(lead.id);
      expect(res.status).toBe(400);

      const after = await db.select({ id: members.id }).from(members).where(eq(members.phone, '0911000004'));
      expect(after.length).toBe(before.length);
    } finally {
      await db.delete(leads).where(eq(leads.id, lead.id));
    }
  });

  it('refuses a lead whose stage is already CONVERTED', async () => {
    const res = await convert(STAGED_LEAD_ID);
    expect(res.status).toBe(400);

    const created = await db.select({ id: members.id }).from(members).where(eq(members.phone, '0911000002'));
    expect(created).toHaveLength(0);
  });

  it('the converted stage shows up in the list filter', async () => {
    const [lead] = await db.insert(leads).values({
      fullName: 'Prospect Filter', phone: '0911000005', branchId: TEST_BRANCH_ID, status: 'TRIAL',
    }).returning();
    try {
      const converted = await convert(lead.id);
      expect(converted.status).toBe(200);
      createdMemberIds.push((await converted.json()).data.member.id);

      const res = await authRequest('/api/leads?status=CONVERTED', { token });
      expect(res.status).toBe(200);
      const body = await res.json();
      const ids = (body.data as Array<{ id?: string; lead?: { id: string } }>).map(r => r.lead?.id ?? r.id);
      expect(ids).toContain(lead.id);
    } finally {
      await db.delete(leads).where(eq(leads.id, lead.id));
    }
  });

  it("cannot reach, convert or delete another gym's lead", async () => {
    const [other] = await db.insert(leads).values({ fullName: 'Other Gym Prospect', phone: '0911000009', branchId: TEST_BRANCH_B_ID, status: 'TRIAL' }).returning();
    try {
      expect((await authRequest(`/api/leads/${other!.id}`, { token })).status).toBe(404);
      expect((await authRequest(`/api/leads/${other!.id}`, { method: 'PATCH', token, body: JSON.stringify({ notes: 'x' }) })).status).toBe(404);
      expect((await convert(other!.id)).status).toBe(404);
      expect((await authRequest(`/api/leads/${other!.id}`, { method: 'DELETE', token })).status).toBe(404);
      const list = await (await authRequest(`/api/leads?limit=100&branchId=${TEST_BRANCH_B_ID}`, { token })).json();
      expect(list.data).toEqual([]);
      const [row] = await db.select().from(leads).where(eq(leads.id, other!.id));
      expect(row).toMatchObject({ status: 'TRIAL', notes: null, convertedMemberId: null });
    } finally {
      await db.delete(leads).where(eq(leads.id, other!.id));
    }
  });

  it('finishes more concurrent edits than the pool has connections', async () => {
    const edits = await Promise.all(Array.from({ length: 25 }, () => authRequest(`/api/leads/${LEAD_ID}`, {
      method: 'PATCH', token, body: JSON.stringify({ assignedToId: TEST_EMPLOYEE_ID }),
    })));
    expect(edits.map(r => r.status)).toEqual(Array(25).fill(200));
  }, 15_000);
});
