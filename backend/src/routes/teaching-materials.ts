import { Hono } from 'hono';
import { and, eq } from 'drizzle-orm';
import { zValidator } from '../utils/member-validator.js';
import { db, teachingMaterials, files } from '../db/index.js';
import { requireAuth, requireTenant, requireRole } from '../middleware/index.js';
import type { AuthVariables, TenantVariables } from '../middleware/index.js';
import {
  validMaterialFile, createMaterialSchema, updateMaterialSchema, toInsertValues, toUpdateValues, toDetailResponse,
  TEACHING_MATERIAL_WITH_FILE_SELECT,
} from './coach-teaching-materials.js';

// Decision 22: management publishes public teaching materials; coach-private ones are never reachable here.
const app = new Hono<{ Variables: AuthVariables & TenantVariables }>();

app.use('*', requireAuth, requireTenant, requireRole('admin', 'manager'));

const publicIn = (tenantId: string) => and(
  eq(teachingMaterials.tenantId, tenantId),
  eq(teachingMaterials.isPublic, true),
  eq(teachingMaterials.isActive, true),
)!;

const notFound = { success: false, error: '找不到教學資源', code: 'NOT_FOUND' } as const;

app.get('/', async (c) => {
  const rows = await db
    .select(TEACHING_MATERIAL_WITH_FILE_SELECT)
    .from(teachingMaterials)
    .leftJoin(files, and(eq(teachingMaterials.fileId, files.id), eq(files.tenantId, teachingMaterials.tenantId)))
    .where(publicIn(c.get('tenantId')!))
    .orderBy(teachingMaterials.category, teachingMaterials.name);
  return c.json({ success: true, data: rows.map(toDetailResponse) });
});

app.get('/:id', async (c) => {
  const [row] = await db
    .select(TEACHING_MATERIAL_WITH_FILE_SELECT)
    .from(teachingMaterials)
    .leftJoin(files, and(eq(teachingMaterials.fileId, files.id), eq(files.tenantId, teachingMaterials.tenantId)))
    .where(and(eq(teachingMaterials.id, c.req.param('id')), publicIn(c.get('tenantId')!)))
    .limit(1);
  if (!row) return c.json(notFound, 404);
  return c.json({ success: true, data: toDetailResponse(row) });
});

app.post('/', zValidator('json', createMaterialSchema), async (c) => {
  if (!await validMaterialFile(c.get('tenantId')!, c.req.valid('json').file_id)) return c.json(notFound, 404);
  // In a transaction so the audit log records who made the change.
  const [material] = await db.transaction(tx => tx
      .insert(teachingMaterials)
      .values({
        ...toInsertValues(c.req.valid('json')),
        isPublic: true,
        createdBy: c.get('user')!.employeeId,
        tenantId: c.get('tenantId')!,
      })
      .returning({ id: teachingMaterials.id }));
  return c.json({ success: true, message: '教學資源已建立', data: material }, 201);
});

app.patch('/:id', zValidator('json', updateMaterialSchema), async (c) => {
  if (!await validMaterialFile(c.get('tenantId')!, c.req.valid('json').file_id)) return c.json(notFound, 404);
  const [material] = await db.transaction(tx => tx
      .update(teachingMaterials)
      .set(toUpdateValues(c.req.valid('json')))
      .where(and(eq(teachingMaterials.id, c.req.param('id')), publicIn(c.get('tenantId')!)))
      .returning({ id: teachingMaterials.id }));
  if (!material) return c.json(notFound, 404);
  return c.json({ success: true, message: '教學資源已更新' });
});

app.delete('/:id', async (c) => {
  const [material] = await db.transaction(tx => tx
      .update(teachingMaterials)
      .set({ isActive: false, updatedAt: new Date() })
      .where(and(eq(teachingMaterials.id, c.req.param('id')), publicIn(c.get('tenantId')!)))
      .returning({ id: teachingMaterials.id }));
  if (!material) return c.json(notFound, 404);
  return c.json({ success: true, message: '教學資源已刪除' });
});

export default app;
