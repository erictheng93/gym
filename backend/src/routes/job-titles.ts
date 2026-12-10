import { invalidateAuthChecks } from '../services/auth-cache.js';
import { outranksActor } from '../services/account-protection.js';
import { Hono } from 'hono';
import { zValidator } from '../utils/member-validator.js';
import { z } from 'zod';
import { db, employees, jobTitles } from '../db/index.js';
import { eq, and } from 'drizzle-orm';
import { requireAuth, requireTenant, requireRole } from '../middleware/index.js';
import type { AuthVariables, TenantVariables } from '../middleware/index.js';

const app = new Hono<{ Variables: AuthVariables & TenantVariables }>();

app.use('*', requireAuth);
app.use('*', requireTenant);

const createJobTitleSchema = z.object({
  name: z.string().min(1, '職稱名稱必填'),
  code: z.string().min(1, '職稱代碼必填').max(20),
  description: z.string().optional(),
  level: z.number().int().min(0).max(100).optional(),
  sort: z.number().int().optional(),
  permissionsConfig: z.record(z.string(), z.unknown()).optional(),
});

const updateJobTitleSchema = createJobTitleSchema.partial();

const JOB_TITLE_SELECT = {
  id: jobTitles.id,
  createdAt: jobTitles.createdAt,
  name: jobTitles.name,
  code: jobTitles.code,
  description: jobTitles.description,
  level: jobTitles.level,
  sort: jobTitles.sort,
  permissionsConfig: jobTitles.permissionsConfig,
  tenantId: jobTitles.tenantId,
};

const JOB_TITLE_RETURNING = JOB_TITLE_SELECT;

const higherTitleError = { success: false, error: '不可管理權限高於自己的職稱' };

// List job titles
app.get('/', async (c) => {
  const tenantId = c.get('tenantId')!;

  const result = await db
    .select(JOB_TITLE_SELECT)
    .from(jobTitles)
    .where(eq(jobTitles.tenantId, tenantId))
    .orderBy(jobTitles.name);

  return c.json({
    success: true,
    data: result,
  });
});

// Get single job title
app.get('/:id', async (c) => {
  const id = c.req.param('id');
  const tenantId = c.get('tenantId')!;

  const [jobTitle] = await db
    .select(JOB_TITLE_SELECT)
    .from(jobTitles)
    .where(and(eq(jobTitles.id, id), eq(jobTitles.tenantId, tenantId)))
    .limit(1);

  if (!jobTitle) {
    return c.json({ success: false, error: '職稱不存在' }, 404);
  }

  return c.json({
    success: true,
    data: jobTitle,
  });
});

// Create job title
app.post('/', requireRole('admin', 'manager'), zValidator('json', createJobTitleSchema), async (c) => {
  const tenantId = c.get('tenantId')!;
  const data = c.req.valid('json');

  if (await outranksActor(db, c.get('user')!, tenantId, { title: data })) return c.json(higherTitleError, 403);

  const [newJobTitle] = await db.transaction(async tx => tx.insert(jobTitles).values({
    ...data,
    tenantId,
  }).returning(JOB_TITLE_RETURNING));

  return c.json({
    success: true,
    data: newJobTitle,
  }, 201);
});

// Update job title
app.patch('/:id', requireRole('admin', 'manager'), zValidator('json', updateJobTitleSchema), async (c) => {
  const id = c.req.param('id');
  const tenantId = c.get('tenantId')!;
  const data = c.req.valid('json');

  const actor = c.get('user')!;
  const where = and(eq(jobTitles.id, id), eq(jobTitles.tenantId, tenantId));
  const result = await db.transaction(async tx => {
    const [existing] = await tx.select(JOB_TITLE_SELECT).from(jobTitles).where(where).for('update');
    if (!existing) return c.json({ success: false, error: '職稱不存在' }, 404);
    if (await outranksActor(tx, actor, tenantId, { title: existing }) ||
        await outranksActor(tx, actor, tenantId, { title: { ...existing, ...data } })) {
      return c.json(higherTitleError, 403);
    }
    const [updated] = await tx.update(jobTitles).set(data).where(where).returning(JOB_TITLE_RETURNING);
    return c.json({ success: true, data: updated });
  });
  if (result.ok && data.code !== undefined) await invalidateAuthChecks();
  return result;
});

// Delete job title
app.delete('/:id', requireRole('admin', 'manager'), async (c) => {
  const id = c.req.param('id');
  const tenantId = c.get('tenantId')!;

  const where = and(eq(jobTitles.id, id), eq(jobTitles.tenantId, tenantId));
  const result = await db.transaction(async tx => {
    const [existing] = await tx.select(JOB_TITLE_SELECT).from(jobTitles).where(where).for('update');
    if (!existing) return c.json({ success: false, error: '職稱不存在' }, 404);
    if (await outranksActor(tx, c.get('user')!, tenantId, { title: existing })) return c.json(higherTitleError, 403);
    const [employee] = await tx.select({ id: employees.id }).from(employees).where(eq(employees.jobTitleId, id)).limit(1);
    if (employee) return c.json({ success: false, error: '仍有員工使用此職稱，無法刪除' }, 400);
    await tx.delete(jobTitles).where(where);
    return c.json({ success: true, message: '職稱已刪除' });
  });
  if (result.ok) await invalidateAuthChecks();
  return result;
});

export default app;
