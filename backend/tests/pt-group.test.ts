import { expect, it } from 'vitest';
import { inSpendOrder } from '../src/services/booking-reservations.js';
import { addDays } from '../src/utils/report-dates.js';

it('orders packages by matching lesson size, then earliest expiry, then id', () => {
  const day = '2027-01-01';
  const rows = [
    { id: 'd', groupSize: 2, endDate: addDays(day, 2) },
    { id: 'c', groupSize: 2, endDate: day },
    { id: 'b', groupSize: 2, endDate: day },
    { id: 'a', groupSize: 1, endDate: day },
  ];
  expect(inSpendOrder(rows, 2).map(row => row.id)).toEqual(['b', 'c', 'd', 'a']);
});
