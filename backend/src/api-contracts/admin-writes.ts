import { z } from 'zod';

export const paymentAmountSchema = z.union([z.string(), z.number()]).transform(Number).pipe(
  z.number().positive().max(99_999_999.99).multipleOf(0.01),
);

/** Why a class pack is refunded after its deadline; required then, ignored before. */
export const lateReasonSchema = z.string().trim().max(200, '例外退款原因最多 200 字').optional().nullable();

export const createPaymentSchema = z.object({
  contractId: z.string().uuid().optional().nullable(),
  memberId: z.string().uuid(),
  amount: paymentAmountSchema,
  paymentMethod: z.enum(['CASH', 'CREDIT_CARD', 'DEBIT_CARD', 'BANK_TRANSFER', 'LINE_PAY', 'OTHER']),
  paymentType: z.enum(['INCOME', 'REFUND']).default('INCOME'),
  branchId: z.string().uuid(),
  // Day the money was received (YYYY-MM-DD); defaults to now. Not in the future
  // (a day counts as started once it has begun in the earliest timezone, UTC+14).
  paymentDate: z.iso.date().optional().nullable(),
  notes: z.string().optional().nullable(),
  // Required for income on a contract with instalments: the one the page showed as due, null for the
  // balance none of them covers. Only compared, never stored.
  receivableId: z.string().uuid().toLowerCase().optional().nullable(),
  lateReason: lateReasonSchema,
}).refine((d) => !d.paymentDate || new Date(`${d.paymentDate}T00:00:00+14:00`) <= new Date(), {
  message: '付款日期不能是未來日期',
  path: ['paymentDate'],
});

// Either a manual entry (memberId + branchId) or a scanned member QR (qrToken, signed by the
// backend: services/checkin-qr.ts). With a token the member comes from the token, never the body.
export const createCheckInSchema = z.object({
  memberId: z.string().uuid().optional(),
  branchId: z.string().uuid().optional(),
  qrToken: z.string().min(1).max(1024).optional(),
  contractId: z.string().uuid().optional(),
  checkInType: z.enum(['ENTRY', 'CLASS', 'FACILITY']).optional().default('ENTRY'),
  checkInMethod: z.enum(['QR_CODE', 'MANUAL', 'CARD']).optional().default('MANUAL'),
  notes: z.string().optional(),
}).refine((d) => d.qrToken || (d.memberId && d.branchId), {
  message: 'memberId 與 branchId 為必填',
});

export const createContractSchema = z.object({
  memberId: z.string().uuid(),
  planId: z.string().uuid(),
  startDate: z.string(),
  endDate: z.string().optional(),
  totalAmount: z.coerce.number().min(0),
  branchId: z.string().uuid(),
  salesPersonId: z.string().uuid().optional().nullable(),
  notes: z.string().optional().nullable(),
});
