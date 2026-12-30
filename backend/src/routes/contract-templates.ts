import { Hono } from 'hono';
import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { contractTemplates, db, PLAN_TYPE } from '../db/index.js';
import { requireAuth, requireTenant, requireRole, type AuthVariables, type TenantVariables } from '../middleware/index.js';
import { generateContractHtml, generatePdfFromHtml, previewContract } from '../services/pdf.js';
import { TERM_FIELDS, templateError } from '../services/contract-terms.js';
import { zValidator } from '../utils/member-validator.js';

const app = new Hono<{ Variables: AuthVariables & TenantVariables }>();
app.use('*', requireAuth, requireTenant);

const content = z.object({
  planType: z.enum(PLAN_TYPE),
  body: z.string().trim().min(1).max(20000),
});
const publish = content.extend({
  name: z.string().trim().min(1).max(100),
  baseVersion: z.number().int().positive().max(2147483646).nullable(),
});

app.get('/', requireRole('admin', 'manager'), async c => {
  const templates = await db.select().from(contractTemplates)
    .where(eq(contractTemplates.tenantId, c.get('tenantId')!))
    .orderBy(desc(contractTemplates.createdAt), desc(contractTemplates.version));
  return c.json({ success: true, data: { templates, fields: TERM_FIELDS } });
});

app.post('/', requireRole('admin'), zValidator('json', publish), async c => {
  const tenantId = c.get('tenantId')!;
  const { baseVersion, ...values } = c.req.valid('json');
  const error = templateError(values.body);
  if (error) return c.json({ success: false, error }, 400);
  const conflict = () => c.json({ success: false, error: '範本已被更新，請重新載入' }, 409);
  try {
    const template = await db.transaction(async tx => {
      if (baseVersion !== null) {
        const [previous] = await tx.update(contractTemplates).set({ isActive: false }).where(and(
          eq(contractTemplates.tenantId, tenantId), eq(contractTemplates.planType, values.planType),
          eq(contractTemplates.isActive, true), eq(contractTemplates.version, baseVersion),
        )).returning({ id: contractTemplates.id });
        if (!previous) return null;
      }
      const [created] = await tx.insert(contractTemplates).values({
        ...values, tenantId, version: (baseVersion ?? 0) + 1, createdBy: c.get('user')!.id,
      }).returning();
      return created;
    });
    return template ? c.json({ success: true, data: template }, 201) : conflict();
  } catch (err) {
    if ((err as { cause?: { code?: string } }).cause?.code === '23505') return conflict();
    throw err;
  }
});

const preview = content.extend({ format: z.enum(['text', 'pdf']) });
app.post('/preview', requireRole('admin'), zValidator('json', preview), async c => {
  const { body, planType, format } = c.req.valid('json');
  const error = templateError(body);
  if (error) return c.json({ success: false, error }, 400);
  const { data, text } = previewContract(planType, body);
  if (format === 'text') return c.json({ success: true, data: { text } });
  const pdf = await generatePdfFromHtml(generateContractHtml(data, { text }));
  return new Response(new Uint8Array(pdf), { headers: {
    'Content-Type': 'application/pdf', 'Content-Disposition': 'attachment; filename="preview.pdf"',
  } });
});

export default app;
