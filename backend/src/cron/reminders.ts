import { and, eq, sql } from 'drizzle-orm';
import { db, tenants, notifications, pushSubscriptions } from '../db/index.js';
import { inQuietHours, memberPreferences } from '../api-contracts/member-notifications.js';
import { emailService } from '../services/email.js';
import { pushService } from '../services/push.js';
import { readSystemSettings } from '../services/system-settings.js';
import { sendSms } from '../services/sms.js';
import { errorForLog } from '../utils/error-log.js';

type Reminder = {
  id: string;
  member_id: string;
  full_name: string;
  email: string | null;
  phone: string;
  notification_preferences: unknown;
  kind: 'contract_expiry' | 'booking_reminder';
  subject: string;
  message: string;
  branch_id: string;
  reference_id: string;
  end_date: string;
  days_left: number;
  contract_no: string;
  plan_type: string | null;
  class_name: string;
  branch_name: string;
  start_time: string;
  data: string | null;
  current: boolean;
};

// The scheduler holds one advisory lock for this job. The inbox row also records
// successful channels so a provider outage can be retried on the next tick.
export async function runMemberReminders() {
  for (const tenant of await db.select({ id: tenants.id, settings: tenants.settings }).from(tenants)) {
    // One gym's failure must not hold up the others
    await runTenantReminders(tenant.id, readSystemSettings(tenant.settings).notificationSettings)
      .catch(error => console.error('[Reminders] Failed for gym', tenant.id, errorForLog(error)));
  }
}

type Settings = ReturnType<typeof readSystemSettings>['notificationSettings'];

async function runTenantReminders(tenantId: string, settings: Settings) {
  const days = JSON.stringify(settings.contractExpiryDays);
  const hours = JSON.stringify(settings.classReminderHours);
  const expirySteps = sql`(SELECT value::int FROM jsonb_array_elements_text(${days}::jsonb))`;
  const classSteps = sql`(SELECT value::int AS hours FROM jsonb_array_elements_text(${hours}::jsonb))`;
  await db.transaction(async tx => tx.execute(sql`
    WITH due AS (
      SELECT c.*, m.full_name, m.notification_preferences, p.type AS plan_type, coalesce(c.sales_person_id, m.sales_person_id) AS salesperson,
        (c.end_date - (now() AT TIME ZONE 'Asia/Taipei')::date) AS days
      FROM contracts c JOIN members m ON m.id = c.member_id AND m.tenant_id = c.tenant_id JOIN membership_plans p ON p.id = c.plan_id
      WHERE c.tenant_id = ${tenantId} AND c.status = 'ACTIVE'
        AND c.start_date < (now() AT TIME ZONE 'Asia/Taipei')::date
        AND (c.end_date - (now() AT TIME ZONE 'Asia/Taipei')::date) IN ${expirySteps}
    ), targets AS (
      SELECT d.*, d.member_id AS target_member, null::uuid AS target_employee FROM due d
      WHERE (d.notification_preferences #>> '{types,contract_expiry}') IS DISTINCT FROM 'false'
      UNION ALL
      SELECT d.*, null::uuid, e.id FROM due d JOIN employees e ON e.tenant_id = d.tenant_id AND e.status = 'ACTIVE'
        AND (e.id = d.salesperson OR EXISTS (SELECT 1 FROM coach_member_assignments a WHERE a.coach_id = e.id
             AND a.member_id = d.member_id AND a.unassigned_at IS NULL))
    )
    INSERT INTO notifications (tenant_id, branch_id, target_member_id, target_employee_id, notification_type,
      reference_type, reference_id, title, message, status, expires_at)
    SELECT t.tenant_id, CASE WHEN t.target_employee IS NOT NULL THEN t.branch_id END, t.target_member, t.target_employee, 'expiring_' || t.days || 'd',
      'contract_expiration', t.id, CASE t.plan_type WHEN 'COUNT_BASED' THEN '可退費期限將屆 - ' ELSE '會籍即將到期 - ' END || t.days || ' 天',
      t.full_name || ' 的合約 ' || t.contract_no || CASE t.plan_type WHEN 'COUNT_BASED' THEN ' 可退費至 ' || t.end_date || '，之後仍可上完剩餘堂數'
        ELSE ' 將於 ' || t.end_date || ' 到期' END,
      'pending',
      (t.end_date + 1)::timestamp AT TIME ZONE 'Asia/Taipei'
    FROM targets t WHERE NOT EXISTS (SELECT 1 FROM notifications n WHERE n.reference_id = t.id
      AND n.notification_type = 'expiring_' || t.days || 'd'
      AND n.target_member_id IS NOT DISTINCT FROM t.target_member AND n.target_employee_id IS NOT DISTINCT FROM t.target_employee
      AND n.expires_at = (t.end_date + 1)::timestamp AT TIME ZONE 'Asia/Taipei')
  `));
  await db.transaction(async tx => tx.execute(sql`
    WITH upcoming AS (
      SELECT b.id, b.member_id, b.booked_at, 'booking' AS reference_type, s.branch_id, c.name, s.session_date, s.start_time
      FROM bookings b JOIN class_sessions s ON s.id = b.session_id JOIN classes c ON c.id = s.class_id
      WHERE b.booking_status = 'CONFIRMED' AND s.session_status = 'SCHEDULED'
        AND s.branch_id IN (SELECT id FROM branches WHERE tenant_id = ${tenantId})
      UNION ALL
      SELECT p.id, p.member_id, p.created_at, 'pt_session', p.branch_id, '教練課', p.session_date, p.start_time
      FROM pt_sessions p WHERE p.tenant_id = ${tenantId} AND p.status = 'BOOKED'
    ), due AS (
      SELECT u.*, m.tenant_id, h.hours, (u.session_date + u.start_time) AT TIME ZONE 'Asia/Taipei' AS starts
      FROM upcoming u JOIN members m ON m.id = u.member_id JOIN branches br ON br.id = u.branch_id AND br.tenant_id = m.tenant_id
      CROSS JOIN ${classSteps} AS h
      WHERE m.tenant_id = ${tenantId}
        AND (m.notification_preferences #>> '{types,booking_reminder}') IS DISTINCT FROM 'false'
    )
    INSERT INTO notifications (tenant_id, branch_id, target_member_id, notification_type, reference_type, reference_id, title, message, status, expires_at)
    SELECT d.tenant_id, NULL, d.member_id, 'booking_reminder_' || d.hours || 'h', d.reference_type, d.id, '課程提醒',
      d.name || ' 將於 ' || d.session_date || ' ' || to_char(d.start_time, 'HH24:MI') || ' 開始', 'pending', d.starts
    FROM due d WHERE d.starts <= now() + make_interval(hours => d.hours)
      AND d.starts > now() + make_interval(hours => coalesce((SELECT max(hours) FROM ${classSteps} steps WHERE hours < d.hours), 0))
      AND d.booked_at <= d.starts - make_interval(hours => d.hours)
      AND NOT EXISTS (SELECT 1 FROM notifications n WHERE n.reference_id = d.id AND n.expires_at = d.starts
        AND n.notification_type = 'booking_reminder_' || d.hours || 'h' AND n.target_member_id = d.member_id)
  `));
  const staffRows = await db.execute<{id: string; user_id: string | null; title: string; message: string; data: string | null; current: boolean}>(sql`
    SELECT n.id, e.user_id, n.title, n.message, n.data,
      c.status = 'ACTIVE' AND n.expires_at = (c.end_date + 1)::timestamp AT TIME ZONE 'Asia/Taipei'
        AND n.expires_at > now() AND substring(n.notification_type from '[0-9]+')::int IN ${expirySteps}
        AND c.end_date - (now() AT TIME ZONE 'Asia/Taipei')::date >= coalesce((SELECT max(step) + 1 FROM ${expirySteps} d(step)
          WHERE step < substring(n.notification_type from '[0-9]+')::int), 0) AS current
    FROM notifications n JOIN employees e ON e.id = n.target_employee_id
      JOIN contracts c ON c.id = n.reference_id
    WHERE n.tenant_id = ${tenantId} AND n.status = 'pending' AND n.reference_type = 'contract_expiration'
      AND n.notification_type ~ '^expiring_[0-9]+d$'
  `);
  for (const row of staffRows) {
    const where = eq(notifications.id, row.id);
    const sent = new Set<string>(row.data ? JSON.parse(row.data) : []);
    let complete = true;
    if (settings.pushEnabled && row.current && row.user_id) {
      const devices = await db.select({ id: pushSubscriptions.id }).from(pushSubscriptions)
        .where(and(eq(pushSubscriptions.userId, row.user_id), eq(pushSubscriptions.isActive, true), eq(pushSubscriptions.notifyContractExpiry, true)));
      for (const device of devices) {
        if (sent.has(device.id)) continue;
        if (await pushService.sendStaffReminder(device.id, row.user_id, { title: row.title, body: row.message, data: { url: '/account/notifications' } })) {
          sent.add(device.id);
          await db.transaction(async tx => tx.update(notifications).set({ data: JSON.stringify([...sent]) }).where(where));
        } else complete = false;
      }
    }
    if (complete) await db.transaction(async tx => tx.update(notifications).set({ status: row.current ? 'active' : 'suppressed' }).where(where));
  }
  const pending = await db.execute<Reminder>(sql`
    SELECT n.id, n.target_member_id AS member_id, m.email, m.full_name, m.phone, m.notification_preferences,
      n.title AS subject, n.message, br.id AS branch_id, n.reference_id, n.data, br.name AS branch_name,
      CASE WHEN n.reference_type IN ('booking', 'pt_session') THEN 'booking_reminder' ELSE 'contract_expiry' END AS kind,
      c.end_date::text, c.end_date - (now() AT TIME ZONE 'Asia/Taipei')::date AS days_left, c.contract_no, mp.type AS plan_type,
      CASE WHEN p.id IS NULL THEN cl.name ELSE '教練課' END AS class_name, to_char(coalesce(s.start_time, p.start_time), 'HH24:MI') AS start_time,
      CASE WHEN n.reference_type IN ('booking', 'pt_session')
        THEN (p.status = 'BOOKED' OR (b.booking_status = 'CONFIRMED' AND s.session_status = 'SCHEDULED'))
        AND n.expires_at = (coalesce(s.session_date, p.session_date) + coalesce(s.start_time, p.start_time)) AT TIME ZONE 'Asia/Taipei'
        AND split_part(n.notification_type, '_', 3) = ANY(SELECT hours::text || 'h' FROM ${classSteps} steps)
        AND n.expires_at > now() + make_interval(hours => coalesce((SELECT max(hours) FROM ${classSteps} steps WHERE hours < substring(n.notification_type from '[0-9]+')::int), 0))
      ELSE c.status = 'ACTIVE' AND n.expires_at = (c.end_date + 1)::timestamp AT TIME ZONE 'Asia/Taipei'
        AND substring(n.notification_type from '[0-9]+')::int IN ${expirySteps}
        AND c.end_date - (now() AT TIME ZONE 'Asia/Taipei')::date >= coalesce((SELECT max(step) + 1 FROM ${expirySteps} d(step)
          WHERE step < substring(n.notification_type from '[0-9]+')::int), 0)
      END AND n.expires_at > now() AS current
    FROM notifications n JOIN members m ON m.id = n.target_member_id AND m.tenant_id = n.tenant_id
      LEFT JOIN contracts c ON n.reference_type = 'contract_expiration' AND c.id = n.reference_id AND c.member_id = m.id
      LEFT JOIN membership_plans mp ON mp.id = c.plan_id
      LEFT JOIN bookings b ON n.reference_type = 'booking' AND b.id = n.reference_id AND b.member_id = m.id
      LEFT JOIN class_sessions s ON s.id = b.session_id LEFT JOIN classes cl ON cl.id = s.class_id
      LEFT JOIN pt_sessions p ON n.reference_type = 'pt_session' AND p.id = n.reference_id AND p.member_id = m.id
      LEFT JOIN branches br ON br.id = coalesce(c.branch_id, s.branch_id, p.branch_id) AND br.tenant_id = n.tenant_id
    WHERE n.tenant_id = ${tenantId} AND n.status = 'pending' AND n.notification_type ~ '^(expiring_[0-9]+d|booking_reminder_[0-9]+h)$'
  `);
  for (const row of pending) {
    try {
      await deliver(row, settings);
    } catch (error) {
      console.error('[Reminders] Delivery failed', row.id, errorForLog(error));
    }
  }
}

async function deliver(row: Reminder, settings: Settings) {
  const prefs = memberPreferences(row.notification_preferences);
  const where = and(eq(notifications.id, row.id), eq(notifications.status, 'pending'));
  if (!row.current || !prefs.types[row.kind]) {
    await db.transaction(async tx => tx.update(notifications).set({ status: 'suppressed' }).where(where));
    return;
  }
  if (inQuietHours(prefs, new Date())) return;
  const sent = new Set<string>(row.data ? JSON.parse(row.data) : []);
  let failed = false;
  async function channel(name: string, send: () => Promise<boolean>) {
    if (sent.has(name)) return;
    if (await send()) {
      sent.add(name);
      await db.transaction(async tx => tx.update(notifications).set({ data: JSON.stringify([...sent]) }).where(where));
    } else failed = true;
  }
  if (settings.pushEnabled && prefs.channels.push) {
    for (const subscription of await pushService.reminderSubscriptions(row.member_id, row.kind)) {
      await channel('push:' + subscription.id, () => pushService.sendReminder(subscription.id, row.member_id,
        { title: row.subject, body: row.message }));
    }
  }
  if (settings.emailEnabled && prefs.channels.email && row.email) await channel('email', () => row.kind === 'contract_expiry' && row.plan_type !== 'COUNT_BASED'
    ? emailService.sendContractExpiry(row.email!, row.full_name, row.contract_no, row.end_date, row.days_left)
    : emailService.send({ to: row.email!, subject: row.subject, text: row.message }));
  if (settings.smsEnabled && (prefs.channels.sms || (failed && prefs.smsFallback)) && row.phone) {
    await channel('sms', async () => (await sendSms({ phoneNumber: row.phone, memberId: row.member_id,
      branchId: row.branch_id, referenceId: row.reference_id, referenceType: row.kind,
      type: row.kind,
      data: { message: row.message, endDate: row.end_date, className: row.class_name, startTime: row.start_time, branchName: row.branch_name },
    })).success);
  }
  if (!failed || (prefs.smsFallback && sent.has('sms'))) {
    await db.transaction(async tx => tx.update(notifications).set({ status: 'active' }).where(where));
  }
}
