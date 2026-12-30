import type { contracts, db } from '../db/index.js';
import type { DbTransaction } from './contract-payment.js';
import { getSystemSettings } from './system-settings.js';
import { addDays } from '../utils/report-dates.js';

export const REVIEW_DAYS = 3;

export function canSign(contract: Pick<typeof contracts.$inferSelect, 'status' | 'contractPdf'>) {
  return contract.status === 'DRAFT' || (!contract.contractPdf && ['ACTIVE', 'PAUSED'].includes(contract.status));
}

/** PRD FR-CON-004 / product decision 5: a contract takes effect only once the member has signed. */
export async function awaitsSignature(contract: Pick<typeof contracts.$inferSelect, 'digitalSignature' | 'contractPdf'>, tenantId: string, exec?: typeof db | DbTransaction) {
  if (contract.digitalSignature && contract.contractPdf) return false;
  return (await getSystemSettings(tenantId, exec)).businessSettings.requireContractSignature;
}

/** Delivery day does not count. Signing starts after three full calendar days. */
export function signableOn(deliveredOn: string): string {
  return addDays(deliveredOn, REVIEW_DAYS + 1);
}
