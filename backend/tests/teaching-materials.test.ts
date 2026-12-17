import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { and, eq, inArray, ne } from 'drizzle-orm';
import { db, teachingMaterials, users } from '../src/db/index.js';
import {
  createTestFixtures,
  cleanupTestFixtures,
  authRequest,
  getAuthToken,
  TEST_TENANT_ID,
  TEST_TENANT_B_ID,
  TEST_USER_ID,
  TEST_EMPLOYEE_ID,
} from './helpers.js';

const PRIVATE_ID = '00000000-0000-4000-8000-0000000000f1';
const OTHER_TENANT_PUBLIC_ID = '00000000-0000-4000-8000-0000000000f2';
const setRole = (role: 'staff' | 'manager' | 'admin') => db.update(users).set({ role }).where(eq(users.id, TEST_USER_ID));

describe('Staff teaching materials API', () => {
  let token: string;
  const send = (path: string, method = 'GET', body?: unknown) => authRequest(`/api/teaching-materials${path}`, {
    method,
    token,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const createPublicMaterial = async () => {
    const res = await send('', 'POST', {
      type: 'VIDEO', category: '暖身', name: '動態暖身', video_url: 'https://cdn.example.com/warmup.mp4', is_public: false,
    });
    expect(res.status).toBe(201);
    return (await res.json()).data.id as string;
  };

  beforeAll(async () => {
    await createTestFixtures();
    token = await getAuthToken();
    await db.insert(teachingMaterials).values([
      { id: PRIVATE_ID, type: 'EXERCISE', category: '私人', name: '教練私人教材', tenantId: TEST_TENANT_ID, createdBy: TEST_EMPLOYEE_ID },
      { id: OTHER_TENANT_PUBLIC_ID, type: 'EXERCISE', category: '他館', name: '他館公用教材', tenantId: TEST_TENANT_B_ID, isPublic: true },
    ]).onConflictDoNothing();
  });

  afterEach(async () => {
    await setRole('admin');
    await db.delete(teachingMaterials).where(
      and(eq(teachingMaterials.tenantId, TEST_TENANT_ID), ne(teachingMaterials.id, PRIVATE_ID))
    );
  });

  afterAll(async () => {
    await db.delete(teachingMaterials).where(inArray(teachingMaterials.tenantId, [TEST_TENANT_ID, TEST_TENANT_B_ID]));
    await cleanupTestFixtures();
  });

  it('lets a manager publish a public material', async () => {
    await setRole('manager');
    const id = await createPublicMaterial();
    const [row] = await db.select().from(teachingMaterials).where(eq(teachingMaterials.id, id));
    expect(row).toMatchObject({ isPublic: true, createdBy: TEST_EMPLOYEE_ID, tenantId: TEST_TENANT_ID, videoUrl: 'https://cdn.example.com/warmup.mp4' });
  });

  it('lists only public materials of the own tenant', async () => {
    const id = await createPublicMaterial();
    const json = await (await send('')).json();
    expect(json.data.map((m: { id: string }) => m.id)).toEqual([id]);
    expect(json.data[0]).toMatchObject({ name: '動態暖身', is_public: true });
  });

  it('reads, updates and soft-deletes a public material', async () => {
    const id = await createPublicMaterial();
    expect((await (await send(`/${id}`)).json()).data).toMatchObject({ category: '暖身', video_url: 'https://cdn.example.com/warmup.mp4' });
    expect((await send(`/${id}`, 'PATCH', { name: '動態暖身（新）' })).status).toBe(200);
    expect((await (await send(`/${id}`)).json()).data.name).toBe('動態暖身（新）');
    expect((await send(`/${id}`, 'DELETE')).status).toBe(200);
    const [row] = await db.select().from(teachingMaterials).where(eq(teachingMaterials.id, id));
    expect(row.isActive).toBe(false);
    expect((await send(`/${id}`)).status).toBe(404);
    expect((await send(`/${id}`, 'DELETE')).status).toBe(404);
  });

  it("returns 404 for a coach's private material and another tenant's public material", async () => {
    for (const id of [PRIVATE_ID, OTHER_TENANT_PUBLIC_ID]) {
      expect((await send(`/${id}`)).status).toBe(404);
      expect((await send(`/${id}`, 'PATCH', { name: 'x' })).status).toBe(404);
      expect((await send(`/${id}`, 'DELETE')).status).toBe(404);
    }
    const rows = await db.select().from(teachingMaterials).where(inArray(teachingMaterials.id, [PRIVATE_ID, OTHER_TENANT_PUBLIC_ID]));
    expect(rows.map(r => [r.name, r.isActive]).sort()).toEqual([['他館公用教材', true], ['教練私人教材', true]]);
  });

  it('rejects front-desk staff', async () => {
    await setRole('staff');
    expect((await send('')).status).toBe(403);
    expect((await send('', 'POST', { type: 'EXERCISE', category: 'x', name: 'y' })).status).toBe(403);
  });

  it('validates the body with the shared schema', async () => {
    expect((await send('', 'POST', { type: 'PODCAST', category: 'x', name: 'y' })).status).toBe(400);
  });
});
