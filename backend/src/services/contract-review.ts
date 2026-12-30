import type { contracts } from '../db/index.js';
import { addDays } from '../utils/report-dates.js';

export const REVIEW_DAYS = 3;

export function canSign(contract: Pick<typeof contracts.$inferSelect, 'status' | 'contractPdf'>) {
  return contract.status === 'DRAFT' || (!contract.contractPdf && ['ACTIVE', 'PAUSED'].includes(contract.status));
}

/** Delivery day does not count. Signing starts after three full calendar days. */
export function signableOn(deliveredOn: string): string {
  return addDays(deliveredOn, REVIEW_DAYS + 1);
}
