import { randomUUID } from 'node:crypto';
import type { legacyContractDocuments } from '../src/db/schema.js';
import { encryptField } from '../src/services/personal-data.js';

type Document = typeof legacyContractDocuments.$inferInsert;

// Shared with Playwright without importing the API server from helpers.ts.
export function makeLegacyContractRow(input: Partial<Document> & Pick<Document, 'tenantId' | 'memberId'>) {
  const id = (input.id ?? randomUUID()).toLowerCase();
  const date = new Date('2020-12-31T17:00:00Z');
  return {
    title: '虛構歷史合約', signedAt: date, createdAt: date, updatedAt: date,
    ...input, id,
    content: encryptField('legacy_contract_documents.content:' + id, input.content ?? '虛構條款'),
    signature: encryptField('legacy_contract_documents.signature:' + id, input.signature ?? '[[{"x":-5,"y":10}]]'),
  };
}
