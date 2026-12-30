import { addDays } from '../utils/report-dates.js';

export const REVIEW_DAYS = 3;

/** Delivery day does not count. Signing starts after three full calendar days. */
export function signableOn(deliveredOn: string): string {
  return addDays(deliveredOn, REVIEW_DAYS + 1);
}
