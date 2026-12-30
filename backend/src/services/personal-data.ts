import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { and, eq, isNotNull } from 'drizzle-orm';
import { classRecords, coachNotes, db, files, legacyContractDocuments, members, ptSessionSignatures } from '../db/index.js';

const DEV_KEY = '0'.repeat(64);

function resolveKey() {
  const production = process.env.NODE_ENV === 'production';
  const hex = process.env.PERSONAL_DATA_KEY || (production ? '' : DEV_KEY);
  if (!/^[0-9a-f]{64}$/i.test(hex) || (production && hex === DEV_KEY)) {
    throw new Error('PERSONAL_DATA_KEY must be 32 random bytes encoded as 64 hex characters');
  }
  if (production) {
    for (const name of ['JWT_SECRET', 'MEMBER_JWT_SECRET', 'COACH_JWT_SECRET', 'CHECKIN_QR_SECRET', 'SESSION_SECRET']) {
      if (hex.toLowerCase() === process.env[name]?.toLowerCase()) throw new Error('PERSONAL_DATA_KEY must differ from ' + name);
    }
  }
  return Buffer.from(hex, 'hex');
}

const key = resolveKey();

// v1 packs a 12-byte IV, a 16-byte tag, then the ciphertext. The row identity is authenticated separately.
export function encryptField(context: string, value: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(context));
  const data = cipher.update(value, 'utf8');
  const end = cipher.final();
  return 'v1.' + Buffer.concat([iv, cipher.getAuthTag(), data, end]).toString('base64url');
}

export function decryptField(context: string, stored: string): string {
  const encoded = stored.slice(3);
  const data = Buffer.from(encoded, 'base64url');
  if (!stored.startsWith('v1.') || data.length < 29 || data.toString('base64url') !== encoded) {
    throw new Error('Cannot decrypt personal data');
  }
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12), { authTagLength: 16 });
    decipher.setAAD(Buffer.from(context));
    decipher.setAuthTag(data.subarray(12, 28));
    return Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString('utf8');
  } catch {
    throw new Error('Cannot decrypt personal data');
  }
}

export async function assertPersonalDataKey(): Promise<void> {
  for (const [field, table, column, extra] of [
    ['members.id_number', members, members.idNumber, undefined],
    ['coach_notes.content', coachNotes, coachNotes.content, undefined],
    ['class_records.member_condition', classRecords, classRecords.memberCondition, undefined],
    ['class_records.coach_notes', classRecords, classRecords.coachNotes, undefined],
    ['legacy_contract_documents.content', legacyContractDocuments, legacyContractDocuments.content, undefined],
    ['legacy_contract_documents.signature', legacyContractDocuments, legacyContractDocuments.signature, undefined],
    ['pt_session_signatures.signature', ptSessionSignatures, ptSessionSignatures.signature, undefined],
    ['files.local_content', files, files.localContent, eq(files.mimeType, 'image/png')],
  ] as const) {
    const sample = await db.select({ id: table.id, stored: column }).from(table)
      .where(extra ? and(isNotNull(column), extra) : isNotNull(column)).limit(5);
    // A damaged row is tolerable only if another value in the same column authenticates.
    if (sample.length && !sample.some(row => {
      try {
        decryptField(field + ':' + row.id, row.stored!);
        return true;
      } catch {
        return false;
      }
    })) throw new Error('PERSONAL_DATA_KEY cannot decrypt sampled values in ' + field);
  }
}
