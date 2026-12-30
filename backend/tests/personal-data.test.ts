import { randomBytes, randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { classRecords, coachNotes, db, files, legacyContractDocuments, members } from '../src/db/index.js';
import { assertPersonalDataKey, decryptField, encryptField } from '../src/services/personal-data.js';
import {
  cleanupCoachTestFixtures, createCoachTestFixtures, legacyContractRow, TEST_CONTRACT_ID, TEST_BOOKING_ID, TEST_BRANCH_ID,
  TEST_COACH_EMPLOYEE_ID, TEST_MEMBER_ID, TEST_TENANT_ID,
} from './helpers.js';

const value = 'A123456789';
const context = 'members.id_number:' + randomUUID();
const load = () => import('../src/services/personal-data.js');
const ids = Array.from({ length: 5 }, () => randomUUID());
beforeAll(createCoachTestFixtures);
afterAll(cleanupCoachTestFixtures);
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.resetModules();
  await db.delete(legacyContractDocuments).where(eq(legacyContractDocuments.tenantId, TEST_TENANT_ID));
  await db.delete(coachNotes).where(eq(coachNotes.memberId, TEST_MEMBER_ID));
  await db.delete(classRecords).where(eq(classRecords.bookingId, TEST_BOOKING_ID));
  await db.delete(files).where(eq(files.tenantId, TEST_TENANT_ID));
  await db.delete(members).where(inArray(members.id, ids));
});

it('uses a fresh IV, a 16-byte tag and unpadded base64url for each v1 envelope', () => {
  const stored = encryptField(context, value);
  expect(stored).toMatch(/^v1\.[A-Za-z0-9_-]+$/);
  expect(Buffer.from(stored.slice(3), 'base64url')).toHaveLength(12 + 16 + value.length);
  expect(stored).not.toContain(value);
  expect(encryptField(context, value)).not.toBe(stored);
  expect(decryptField(context, stored)).toBe(value);
});

it('rejects changes to the IV, tag, ciphertext, format, member or key without echoing data', async () => {
  const stored = encryptField(context, value);
  const key = randomBytes(32).toString('hex');
  vi.stubEnv('PERSONAL_DATA_KEY', key);
  vi.resetModules();
  const other = await load();
  const invalid = [value, 'v2' + stored.slice(2), stored + '=', 'v1.AA'];
  for (const offset of [0, 12, 28]) {
    const bytes = Buffer.from(stored.slice(3), 'base64url');
    bytes[offset] = bytes[offset]! ^ 1;
    invalid.push('v1.' + bytes.toString('base64url'));
  }
  for (const bad of invalid) expect(() => decryptField(context, bad)).toThrow(/^Cannot decrypt personal data$/);
  expect(() => decryptField(context + '1', stored)).toThrow(/^Cannot decrypt personal data$/);
  expect(() => other.decryptField(context, stored)).toThrow(/^Cannot decrypt personal data$/);
});

it('requires a distinct 32-byte production key before loading the module', async () => {
  vi.stubEnv('NODE_ENV', 'production');
  for (const bad of [undefined, '', 'abc', 'g'.repeat(64), '0'.repeat(64), 'change-me-in-production', 'a'.repeat(65)]) {
    vi.stubEnv('PERSONAL_DATA_KEY', bad);
    vi.resetModules();
    await expect(load()).rejects.toThrow('PERSONAL_DATA_KEY');
  }
  const key = randomBytes(32).toString('hex');
  vi.stubEnv('PERSONAL_DATA_KEY', key);
  for (const name of ['JWT_SECRET', 'MEMBER_JWT_SECRET', 'COACH_JWT_SECRET', 'CHECKIN_QR_SECRET', 'SESSION_SECRET']) {
    vi.stubEnv(name, key.toUpperCase());
    vi.resetModules();
    await expect(load()).rejects.toThrow('PERSONAL_DATA_KEY');
    vi.stubEnv(name, undefined);
  }
  vi.resetModules();
  await expect(load()).resolves.toBeDefined();
});

const row = (id: string, idNumber: string) => ({
  id, idNumber, branchId: TEST_BRANCH_ID, tenantId: TEST_TENANT_ID, fullName: 'Test',
  memberCode: id.slice(0, 18), phone: '', joinDate: '2026-01-01',
});

it('rejects a plaintext ID at the database boundary', async () => {
  await expect(db.insert(members).values(row(ids[0]!, value))).rejects.toMatchObject({
    cause: { constraint_name: 'members_id_number_encrypted' },
  });
});

const note = { coachId: TEST_COACH_EMPLOYEE_ID, memberId: TEST_MEMBER_ID, noteType: 'PROGRESS' as const };
const record = { coachId: TEST_COACH_EMPLOYEE_ID, bookingId: TEST_BOOKING_ID, classDate: '2026-01-01' };

it('rejects plaintext in each protected coaching column', async () => {
  await expect(db.insert(coachNotes).values({ ...note, content: 'plaintext' })).rejects.toMatchObject({
    cause: { constraint_name: 'coach_notes_content_encrypted' },
  });
  await expect(db.insert(classRecords).values({ ...record, memberCondition: 'plaintext' })).rejects.toMatchObject({
    cause: { constraint_name: 'class_records_member_condition_encrypted' },
  });
  await expect(db.insert(classRecords).values({ ...record, coachNotes: 'plaintext' })).rejects.toMatchObject({
    cause: { constraint_name: 'class_records_coach_notes_encrypted' },
  });
});

it('rejects plaintext base64 in files.local_content and validates PNG rows on startup', async () => {
  await expect(db.insert(files).values({
    tenantId: TEST_TENANT_ID, filename: 'sig.png', mimeType: 'image/png',
    storageKey: 'db:test/sig.png', localContent: 'aGVsbG8=',
  })).rejects.toMatchObject({
    cause: { constraint_name: 'files_local_content_encrypted' },
  });
  const id = randomUUID();
  await db.insert(files).values({
    id, tenantId: TEST_TENANT_ID, filename: 'sig.png', mimeType: 'image/png',
    storageKey: 'db:test/sig.png', localContent: encryptField('files.local_content:' + id, 'aGVsbG8='),
  });
  await assertPersonalDataKey();
  vi.stubEnv('PERSONAL_DATA_KEY', randomBytes(32).toString('hex'));
  vi.resetModules();
  await expect((await load()).assertPersonalDataKey()).rejects.toThrow('files.local_content');
});

it('detects a wrong key from notes alone when there are no member ID numbers', async () => {
  const id = randomUUID();
  await db.insert(coachNotes).values({ ...note, id, content: encryptField('coach_notes.content:' + id, 'test') });
  await assertPersonalDataKey();
  vi.stubEnv('PERSONAL_DATA_KEY', randomBytes(32).toString('hex'));
  vi.resetModules();
  await expect((await load()).assertPersonalDataKey()).rejects.toThrow('coach_notes.content');
});

it('checks both class fields independently even when a member ID decrypts', async () => {
  const id = ids[0]!;
  await db.insert(members).values(row(id, encryptField('members.id_number:' + id, value)));
  const invalid = encryptField(context, 'test');
  await db.insert(classRecords).values({ ...record, id, memberCondition: invalid, coachNotes: invalid });
  await expect(assertPersonalDataKey()).rejects.toThrow('class_records.member_condition');
  await db.update(classRecords).set({ memberCondition: encryptField('class_records.member_condition:' + id, 'test') })
    .where(eq(classRecords.id, id));
  await expect(assertPersonalDataKey()).rejects.toThrow('class_records.coach_notes');
});

it('permits an empty database and a damaged row but rejects a mismatched restore key', async () => {
  await assertPersonalDataKey();
  await db.insert(members).values(ids.map(id => row(id, encryptField('members.id_number:' + id, value))));
  await assertPersonalDataKey();
  await db.update(members).set({ idNumber: encryptField(context, value) }).where(eq(members.id, ids[0]!));
  await assertPersonalDataKey();
  vi.stubEnv('PERSONAL_DATA_KEY', randomBytes(32).toString('hex'));
  vi.resetModules();
  await expect((await load()).assertPersonalDataKey()).rejects.toThrow('PERSONAL_DATA_KEY');
});

it('refuses to listen in production when existing IDs use a different key', async () => {
  const id = ids[0]!;
  await db.insert(members).values(row(id, encryptField('members.id_number:' + id, value)));
  const serve = vi.fn();
  vi.doMock('@hono/node-server', () => ({ serve }));
  vi.stubEnv('NODE_ENV', 'production');
  vi.stubEnv('ENABLE_CRON', 'false');
  vi.stubEnv('MEMBER_APP_URL', 'https://members.example.test');
  for (const name of ['PERSONAL_DATA_KEY', 'MEMBER_JWT_SECRET', 'COACH_JWT_SECRET', 'CHECKIN_QR_SECRET']) {
    vi.stubEnv(name, randomBytes(32).toString('hex'));
  }
  try {
    vi.resetModules();
    await expect(import('../src/app.js')).rejects.toThrow('PERSONAL_DATA_KEY');
    expect(serve).not.toHaveBeenCalled();
  } finally {
    vi.doUnmock('@hono/node-server');
  }
});

it.each(['content', 'signature'] as const)('rejects plaintext legacy %s', async column => {
  await expect(db.insert(legacyContractDocuments).values({ ...legacyContractRow(), [column]: 'plaintext' }))
    .rejects.toMatchObject({ cause: { constraint_name: 'legacy_contract_documents_encrypted' } });
});

it('rejects a legacy document linked without a reason', async () => {
  await expect(db.insert(legacyContractDocuments).values({ ...legacyContractRow(), contractId: TEST_CONTRACT_ID }))
    .rejects.toMatchObject({ cause: { constraint_name: 'legacy_contract_documents_link_reason' } });
});

it.each(['content', 'signature'] as const)('checks the legacy %s encryption key at startup', async column => {
  const doc = legacyContractRow();
  vi.stubEnv('PERSONAL_DATA_KEY', randomBytes(32).toString('hex'));
  vi.resetModules();
  const other = await load();
  const field = 'legacy_contract_documents.' + column;
  doc[column] = other.encryptField(field + ':' + doc.id, '測試');
  await db.insert(legacyContractDocuments).values(doc);
  await expect(assertPersonalDataKey()).rejects.toThrow(field);
});
