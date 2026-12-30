import { COMMISSION_BEFORE_PAYROLL, readSystemSettings, validateSystemPatch } from '../services/system-settings.js';
import { Hono } from 'hono';
import { z } from 'zod';
import { zValidator } from '../utils/member-validator.js';
import { db, tenants } from '../db/index.js';
import { eq, sql } from 'drizzle-orm';
import { requireAuth, requireTenant, requireRole } from '../middleware/index.js';
import type { AuthVariables, TenantVariables } from '../middleware/index.js';
import { validateBranding, mergeBranding } from '../types/branding.js';
import type { TenantBranding } from '../types/branding.js';
import { invalidateBrandingCache } from './branding.js';

const TENANT_DETAIL_SELECT = {
  id: tenants.id,
  name: tenants.name,
  slug: tenants.slug,
  planType: tenants.planType,
  status: tenants.tenantStatus,
  trialEndsAt: tenants.trialEndsAt,
  billingCycle: tenants.billingCycle,
  nextBillingDate: tenants.nextBillingDate,
  settings: tenants.settings,
};

const TENANT_SETTINGS_SELECT = {
  slug: tenants.slug,
  settings: tenants.settings,
};

const TENANT_BRANDING_SELECT = {
  settings: tenants.settings,
};

const app = new Hono<{ Variables: AuthVariables & TenantVariables }>();

// All routes require authentication and tenant context
app.use('*', requireAuth);
app.use('*', requireTenant);

/**
 * GET /api/tenant
 * Get current tenant information
 */
app.get('/', async (c) => {
  const tenantId = c.get('tenantId');

  if (!tenantId) {
    return c.json({ success: false, error: '無租戶上下文' }, 400);
  }

  const [tenant] = await db
    .select(TENANT_DETAIL_SELECT)
    .from(tenants)
    .where(eq(tenants.id, tenantId))
    .limit(1);

  if (!tenant) {
    return c.json({ success: false, error: '找不到租戶' }, 404);
  }

  if (['staff', 'vice_manager'].includes(c.get('user')?.role ?? '')) {
    const { id, name, slug, status, planType, trialEndsAt } = tenant;
    return c.json({ success: true, data: { id, name, slug, status, planType, trialEndsAt,
      groupClassesEnabled: readSystemSettings(tenant.settings).bookingSettings.groupClassesEnabled } });
  }
  return c.json({
    success: true,
    data: { ...tenant, settings: { ...(tenant.settings as Record<string, unknown>), system: readSystemSettings(tenant.settings) } },
  });
});

/**
 * PATCH /api/tenant/settings
 * Update tenant settings (including branding)
 *
 * Request body can include:
 * - branding: TenantBranding configuration
 * - other settings as needed
 */
app.patch('/settings', requireRole('super_admin', 'admin', 'manager'), async (c) => {
  const tenantId = c.get('tenantId');

  if (!tenantId) {
    return c.json({ success: false, error: '無租戶上下文' }, 400);
  }

  try {
    const body = await c.req.json<Record<string, unknown> & { branding?: Partial<TenantBranding> }>();
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return c.json({ success: false, error: '請輸入有效的設定資料' }, 400);
    }
    if (c.get('user')?.role === 'manager' && Object.keys(body).some(key => key !== 'system')) {
      return c.json({ success: false, error: '店長僅可修改場館系統設定' }, 403);
    }
    const { branding, system, ...otherSettings } = body;
    return await db.transaction(async tx => {
      // Fetch current tenant settings
      const [tenant] = await tx
        .select(TENANT_SETTINGS_SELECT)
        .from(tenants)
        .where(eq(tenants.id, tenantId))
        .limit(1).for('update');

      if (!tenant) {
        return c.json({ success: false, error: '找不到租戶' }, 404);
      }

      const currentSettings = (tenant.settings || {}) as Record<string, unknown>;

      const validatedSystem = system === undefined ? undefined : validateSystemPatch(currentSettings, system);
      if (validatedSystem && !validatedSystem.success) {
        const issue = validatedSystem.error.issues[0];
        return c.json({ success: false, error: issue?.message === COMMISSION_BEFORE_PAYROLL ? issue.message
          : `設定格式或範圍錯誤（${issue?.path.join('.') || 'system'}）` }, 400);
      }

      // Validate and merge branding if provided
      let newBranding: TenantBranding | undefined;
      if (branding) {
        const validationErrors = validateBranding(branding);
        if (validationErrors.length > 0) {
          return c.json({
            success: false,
            error: '品牌設定格式錯誤',
            details: validationErrors
          }, 400);
        }
        // Merge with existing branding or defaults
        const existingBranding = currentSettings.branding as Partial<TenantBranding> | undefined;
        newBranding = mergeBranding({ ...existingBranding, ...branding });
      }

      // Build new settings object
      const patch = {
        ...otherSettings,
        ...(validatedSystem?.success && { system: validatedSystem.data }),
        ...(newBranding && { branding: newBranding })
      };

      // Update tenant settings
      const [saved] = await tx
        .update(tenants)
        .set({
          settings: sql`coalesce(${tenants.settings}, '{}'::jsonb) || ${JSON.stringify(patch)}::jsonb`,
          updatedAt: new Date()
        })
        .where(eq(tenants.id, tenantId)).returning({ settings: tenants.settings });

      if (!saved) return c.json({ success: false, error: '找不到租戶' }, 404);

      if (tenant.slug) {
        invalidateBrandingCache(tenant.slug);
      }

      return c.json({
        success: true,
        message: '設定已更新',
        data: { settings: saved.settings }
      });
    });
  } catch (error) {
    console.error('[Tenant API] Error updating settings:', error);
    return c.json({
      success: false,
      error: '更新設定失敗'
    }, 500);
  }
});

// The commission rate alone, for front-desk job titles that may edit settings (decision 106, staff-permissions.ts)
app.get('/commission', requireRole('admin', 'manager', 'staff'), async (c) => {
  const [tenant] = await db.select(TENANT_BRANDING_SELECT).from(tenants).where(eq(tenants.id, c.get('tenantId')!)).limit(1);
  return c.json({ success: true, data: { commissionPercent: readSystemSettings(tenant?.settings).payrollSettings.commissionPercent } });
});

app.patch('/commission', requireRole('admin', 'manager', 'staff'),
  zValidator('json', z.strictObject({ commissionPercent: z.number() })), async (c) => {
    const { commissionPercent } = c.req.valid('json');
    return db.transaction(async tx => {
      const target = eq(tenants.id, c.get('tenantId')!);
      const [tenant] = await tx.select(TENANT_BRANDING_SELECT).from(tenants).where(target).limit(1).for('update');
      const system = validateSystemPatch(tenant?.settings, { payrollSettings: { commissionPercent } });
      if (!system.success) return c.json({ success: false, error: '佣金比例須為 0–100，最多兩位小數' }, 400);
      await tx.update(tenants).set({
        settings: sql`coalesce(${tenants.settings}, '{}'::jsonb) || ${JSON.stringify({ system: system.data })}::jsonb`,
        updatedAt: new Date(),
      }).where(target);
      return c.json({ success: true, data: { commissionPercent } });
    });
  });

// The support contacts alone, for front-desk job titles that may edit them (decision 114, staff-permissions.ts)
app.get('/support', requireRole('admin', 'manager', 'staff'), async (c) => {
  const [tenant] = await db.select(TENANT_BRANDING_SELECT).from(tenants).where(eq(tenants.id, c.get('tenantId')!)).limit(1);
  return c.json({ success: true, data: readSystemSettings(tenant?.settings).supportSettings });
});

app.patch('/support', requireRole('admin', 'manager', 'staff'),
  zValidator('json', z.strictObject({ lineId: z.string(), email: z.string(), faq: z.array(z.unknown()).optional() })), async (c) => {
    return db.transaction(async tx => {
      const target = eq(tenants.id, c.get('tenantId')!);
      const [tenant] = await tx.select(TENANT_BRANDING_SELECT).from(tenants).where(target).limit(1).for('update');
      const system = validateSystemPatch(tenant?.settings, { supportSettings: c.req.valid('json') });
      if (!system.success) return c.json({ success: false, error: 'LINE 官方帳號 ID 須以 @ 開頭，Email 須為有效格式；常見問題最多 20 題，問題（100 字內）與答案（500 字內）都要填寫' }, 400);
      await tx.update(tenants).set({
        settings: sql`coalesce(${tenants.settings}, '{}'::jsonb) || ${JSON.stringify({ system: system.data })}::jsonb`,
        updatedAt: new Date(),
      }).where(target);
      return c.json({ success: true, data: system.data.supportSettings });
    });
  });

/**
 * GET /api/tenant/settings/branding
 * Get current tenant branding configuration
 */
app.get('/settings/branding', async (c) => {
  const tenantId = c.get('tenantId');

  if (!tenantId) {
    return c.json({ success: false, error: '無租戶上下文' }, 400);
  }

  try {
    const [tenant] = await db
      .select(TENANT_BRANDING_SELECT)
      .from(tenants)
      .where(eq(tenants.id, tenantId))
      .limit(1);

    if (!tenant) {
      return c.json({ success: false, error: '找不到租戶' }, 404);
    }

    const settings = (tenant.settings || {}) as Record<string, unknown>;
    const brandingData = settings.branding as Partial<TenantBranding> | undefined;
    const branding = mergeBranding(brandingData || {});

    return c.json({
      success: true,
      data: branding
    });
  } catch (error) {
    console.error('[Tenant API] Error fetching branding:', error);
    return c.json({
      success: false,
      error: '獲取品牌設定失敗'
    }, 500);
  }
});

export default app;
