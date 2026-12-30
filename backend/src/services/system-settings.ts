import { addMonths, localToday } from '../utils/report-dates.js';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { db, tenants } from '../db/index.js';
import type { DbTransaction } from './contract-payment.js';

const integer = (min: number, max: number, fallback: number) => z.number().int().min(min).max(max).default(fallback);
const offsets = (max: number, limit: number, fallback: number[]) =>
  z.array(z.number().int().min(1).max(max)).min(1).max(limit)
    .refine(values => new Set(values).size === values.length, '提醒時間不可重複').default(fallback);

const security = z.strictObject({
  maxLoginAttempts: integer(3, 10, 5), lockoutMinutes: integer(1, 60, 5),
  sessionTimeout: integer(30, 1440, 480), passwordMinLength: integer(8, 32, 8),
});
const booking = z.strictObject({
  groupClassesEnabled: z.boolean().default(false),
  advanceBookingDays: integer(1, 90, 14), deductNoShow: z.boolean().default(false),
  cancelBeforeHours: integer(0, 72, 0), attendanceOpenMinutes: integer(0, 120, 30), attendanceCloseHours: integer(0, 48, 24),
});
const business = z.strictObject({
  allowCrossBranchEntry: z.boolean().default(true), requireContractSignature: z.boolean().default(true),
});
const notification = z.strictObject({
  contractExpiryDays: offsets(90, 3, [30, 14, 7]), classReminderHours: offsets(72, 2, [24, 2]),
  emailEnabled: z.boolean().default(true), pushEnabled: z.boolean().default(true), smsEnabled: z.boolean().default(false),
});
const payroll = z.strictObject({
  coachBonus: integer(0, 1000000, 0), seniorCoachBonus: integer(0, 1000000, 0), groupBonus: integer(0, 1000000, 0),
  // Not after the first day of next month (Taipei): a far date would silently zero every commission
  commissionStartDate: z.iso.date().refine(date => date <= addMonths(localToday().slice(0, 7) + '-01', 1)).nullable().default(null),
  commissionPercent: z.number().min(0).max(100).multipleOf(0.01).default(0),
  // First month payroll is calculated here; earlier months belong to the old system. Not after next month (Taipei)
  payrollStartPeriod: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/)
    .refine(period => period <= addMonths(localToday().slice(0, 7) + '-01', 1).slice(0, 7)).nullable().default(null),
});
// Shown on the member app's support page; an empty value is not shown
const support = z.strictObject({
  lineId: z.string().trim().regex(/^(@[A-Za-z0-9._-]{1,30})?$/).default(''),
  email: z.union([z.literal(''), z.string().trim().max(255).pipe(z.email())]).default(''),
  // Sent with every member profile, so kept short
  faq: z.array(z.strictObject({ question: z.string().trim().min(1).max(100), answer: z.string().trim().min(1).max(500) })).max(20).default([]),
});
const groups = { supportSettings: support, payrollSettings: payroll, securitySettings: security, bookingSettings: booking, businessSettings: business, notificationSettings: notification };
export const systemSettingsSchema = z.strictObject(groups);
export const COMMISSION_BEFORE_PAYROLL = '佣金起算日不可早於薪資起算月的 1 日';
export type SystemSettings = z.infer<typeof systemSettingsSchema>;

export function readSystemSettings(settings: unknown): SystemSettings {
  const raw = (settings as { system?: Record<string, Record<string, unknown>> } | null)?.system;
  const result = Object.fromEntries(Object.entries(groups).map(([name, group]) => {
    const stored = raw?.[name];
    const values = Object.fromEntries(Object.entries(group.shape).map(([key, field]) => {
      const value = field.safeParse(stored?.[key]);
      return [key, value.success ? value.data : field.parse(undefined)];
    }));
    return [name, values];
  }));
  return result as SystemSettings;
}

export function validateSystemPatch(current: unknown, patch: unknown) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return systemSettingsSchema.safeParse(patch);
  const stored = readSystemSettings(current);
  const merged: Record<string, unknown> = Object.assign(Object.create(null), stored);
  for (const [key, value] of Object.entries(patch)) {
    merged[key] = Object.hasOwn(stored, key) && value && typeof value === 'object' && !Array.isArray(value)
      ? { ...stored[key as keyof SystemSettings], ...value } : value;
  }
  const result = systemSettingsSchema.safeParse(merged);
  if (result.success) {
    const pay = result.data.payrollSettings, before = stored.payrollSettings;
    const payrollStart = pay.payrollStartPeriod ? pay.payrollStartPeriod + '-01' : '';
    const thisMonth = localToday().slice(0, 7) + '-01';
    pay.commissionStartDate ??= before.commissionStartDate
      ?? (pay.commissionPercent ? (payrollStart > thisMonth ? payrollStart : thisMonth) : null);
    // Payroll never calculates the months before its start, so their commission could not be paid. An older stored pair must not block other changes.
    if (pay.commissionStartDate && pay.commissionStartDate < payrollStart
      && (pay.commissionStartDate !== before.commissionStartDate || pay.payrollStartPeriod !== before.payrollStartPeriod)) {
      return { success: false as const, error: new z.ZodError([{ code: 'custom', path: ['payrollSettings', 'commissionStartDate'], message: COMMISSION_BEFORE_PAYROLL }]) };
    }
  }
  return result;
}

/** Inside a transaction pass it: asking the pool for a second connection there can exhaust it */
export async function getSystemSettings(tenantId: string, exec: typeof db | DbTransaction = db) {
  const [tenant] = await exec.select({ settings: tenants.settings }).from(tenants).where(eq(tenants.id, tenantId)).limit(1);
  return readSystemSettings(tenant?.settings);
}
