import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { classRecords } from '../db/index.js';
import type { DbTransaction } from './contract-payment.js';
import { decryptField, encryptField } from './personal-data.js';

export const classRecordSchema = z.object({
  warmup: z.string().optional(),
  main: z.record(z.string(), z.unknown()).optional(),
  cooldown: z.string().optional(),
  member_condition: z.string().optional(),
  coach_notes: z.string().optional(),
  next_plan: z.string().optional(),
});

/** Member condition and coach notes are health data and stay encrypted in the database. */
export function decryptHealthText<T extends { id: string; coachNotes: string | null; memberCondition?: string | null }>(row: T): T {
  const open = (column: string, value: string | null) => value === null ? null : decryptField(`class_records.${column}:${row.id}`, value);
  return { ...row, coachNotes: open('coach_notes', row.coachNotes),
    ...row.memberCondition !== undefined && { memberCondition: open('member_condition', row.memberCondition) } };
}

/** The caller must hold the lock on the booking's class session or on the personal lesson. */
export async function saveClassRecord(tx: DbTransaction, lesson: { bookingId: string } | { ptSessionId: string },
  record: z.infer<typeof classRecordSchema>, meta: { coachId: string; classDate: string }) {
  const [existing] = await tx.select({ id: classRecords.id }).from(classRecords).where('bookingId' in lesson
    ? eq(classRecords.bookingId, lesson.bookingId) : eq(classRecords.ptSessionId, lesson.ptSessionId));
  const id = existing?.id ?? randomUUID();
  // Drizzle skips undefined on update. An explicit empty string clears the field.
  const healthText = (column: string, value: string | undefined) =>
    value === undefined ? undefined : value === '' ? null : encryptField(`class_records.${column}:${id}`, value);
  const fields = {
    warmupContent: record.warmup,
    mainContent: record.main,
    cooldownContent: record.cooldown,
    memberCondition: healthText('member_condition', record.member_condition),
    coachNotes: healthText('coach_notes', record.coach_notes),
    nextPlan: record.next_plan,
  };
  const [saved] = existing
    ? await tx.update(classRecords).set({ ...fields, updatedAt: new Date() }).where(eq(classRecords.id, id)).returning()
    : await tx.insert(classRecords).values({ ...fields, ...lesson, ...meta, id }).returning();
  return saved!;
}
