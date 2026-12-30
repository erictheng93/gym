import { Hono, type Context } from 'hono';
import { and, asc, eq, exists, inArray, lt } from 'drizzle-orm';
import { z } from 'zod';
import { branches, contractReceivables, contracts, db, members } from '../db/index.js';
import { requireAuth, requireRole, requireTenant, type AuthVariables, type TenantVariables } from '../middleware/index.js';
import { getStaffBranchIds, requireNonCoachStaff } from '../middleware/staff-scope.js';
import { withAuditReason } from '../services/audit-context.js';
import { toCents, type DbTransaction } from '../services/contract-payment.js';
import { instalmentsOf, receivableStates, type ReceivableState } from '../services/contract-receivables.js';
import { lockContract } from '../services/contract-resume.js';
import { zValidator } from '../utils/member-validator.js';
import { localToday } from '../utils/report-dates.js';

type Env = { Variables: AuthVariables & TenantVariables };
const app = new Hono<Env>();
app.use('*', requireAuth, requireTenant, requireNonCoachStaff);

const listSchema = z.object({
  state: z.enum(['open', 'overdue', 'ended']).default('open'),
  branchId: z.uuid().optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

app.get('/', zValidator('query', listSchema), async c => {
  const { state, branchId, page, limit } = c.req.valid('query');
  const branchIds = (await getStaffBranchIds(c)).filter(id => !branchId || id === branchId.toLowerCase());
  const today = localToday();
  const instalments = db.select({ id: contractReceivables.id }).from(contractReceivables).where(eq(contractReceivables.contractId, contracts.id));
  // shortcut: every contract with a balance is derived in memory so the rule lives in one place; move it to SQL past a few thousand of them.
  const owing = await db.select({
    contractId: contracts.id, contractNo: contracts.contractNo, contractStatus: contracts.status, memberId: contracts.memberId, memberName: members.fullName,
    branchId: contracts.branchId, branchName: branches.name, totalAmount: contracts.totalAmount, paidAmount: contracts.paidAmount,
  }).from(contracts).innerJoin(members, eq(members.id, contracts.memberId)).innerJoin(branches, eq(branches.id, contracts.branchId))
    .where(and(eq(contracts.tenantId, c.get('tenantId')!), inArray(contracts.branchId, branchIds), lt(contracts.paidAmount, contracts.totalAmount),
      state === 'ended' ? and(inArray(contracts.status, ['EXPIRED', 'CANCELLED']), exists(instalments)) : inArray(contracts.status, ['ACTIVE', 'PAUSED'])));
  const rows = owing.length ? await db.select().from(contractReceivables).where(inArray(contractReceivables.contractId, owing.map(row => row.contractId)))
    .orderBy(asc(contractReceivables.dueDate), asc(contractReceivables.id)) : [];
  const byContract = new Map<string, typeof rows>();
  for (const row of rows) byContract.set(row.contractId, [...byContract.get(row.contractId) ?? [], row]);

  const due = owing.flatMap(({ totalAmount, paidAmount, ...contract }) =>
    receivableStates({ totalAmount, paidAmount, status: contract.contractStatus }, byContract.get(contract.contractId) ?? [], today)
      .filter(row => toCents(row.outstanding) > 0 && (state !== 'overdue' || row.overdue))
      .map(row => ({ ...contract, ...row })))
    // Unscheduled balances have no date and come last.
    .sort((a, b) => (a.dueDate ?? '9999').localeCompare(b.dueDate ?? '9999') || a.contractNo.localeCompare(b.contractNo));
  const sum = (list: ReceivableState[]) => list.reduce((cents, row) => cents + toCents(row.outstanding), 0) / 100;
  return c.json({ success: true, data: due.slice((page - 1) * limit, page * limit),
    meta: { total: due.length, page, limit, totalPages: Math.ceil(due.length / limit) },
    summary: { outstanding: sum(due), overdue: sum(due.filter(row => row.overdue)) } });
});

type Refusal = { status: 400 | 404 | 409; error: string };
type Target = { index: number; states: ReceivableState[]; row: ReceivableState };

/** Runs `write` with the contract of one instalment locked, so payments and other changes to it wait. */
async function changeInstalment(c: Context<Env>, write: (tx: DbTransaction, target: Target) => Promise<Refusal | undefined>) {
  const id = c.req.param('id')!;
  const branchIds = await getStaffBranchIds(c);
  const result = await db.transaction(async (tx): Promise<Refusal | { data: ReceivableState[] }> => {
    const missing = { status: 404, error: '分期不存在' } as const;
    if (!z.uuid().safeParse(id).success) return missing;
    const [found] = await tx.select({ contractId: contractReceivables.contractId }).from(contractReceivables).where(eq(contractReceivables.id, id));
    const contract = found && await lockContract(tx, found.contractId, c.get('tenantId')!, branchIds);
    if (!contract) return missing;
    const read = async () => receivableStates(contract, await instalmentsOf(tx, contract.id), localToday());
    const states = await read();
    const index = states.findIndex(row => row.id === id.toLowerCase());
    // The schedule was replaced while this request waited for the lock.
    if (index < 0) return missing;
    return await write(tx, { index, states, row: states[index]! }) ?? { data: await read() };
  });
  return 'error' in result ? c.json({ success: false, error: result.error }, result.status) : c.json({ success: true, data: result.data });
}

const reason = z.string().trim().min(1, '請填寫原因').max(500, '原因最多 500 字');

app.patch('/:id', requireRole('admin', 'manager'), zValidator('json', z.object({ dueDate: z.iso.date(), reason })), c => {
  const { dueDate, reason } = c.req.valid('json');
  return withAuditReason(reason, () => changeInstalment(c, async (tx, { index, states, row }) => {
    if (!toCents(row.outstanding)) return { status: 400, error: '這期已收清，不能改到期日' };
    // Payments settle the earliest due date first: passing a neighbour would move money already received to another instalment.
    const previous = states[index - 1]?.dueDate, next = states[index + 1]?.dueDate;
    if (previous && dueDate <= previous) return { status: 400, error: `到期日必須晚於前一期（${previous}）` };
    if (next && dueDate >= next) return { status: 400, error: `到期日必須早於後一期（${next}）` };
    await tx.update(contractReceivables).set({ dueDate, updatedAt: new Date() }).where(eq(contractReceivables.id, row.id!));
    return;
  }));
});

const writeOffSchema = z.object({ reason, expectedOutstanding: z.union([z.string().min(1), z.number()]).transform(Number).pipe(z.number().min(0)) });
app.post('/:id/write-off', requireRole('admin', 'manager'), zValidator('json', writeOffSchema), c => {
  const { reason, expectedOutstanding } = c.req.valid('json');
  return withAuditReason(reason, () => changeInstalment(c, async (tx, { row }) => {
    if (toCents(row.outstanding) !== toCents(expectedOutstanding)) return { status: 409, error: '這期的未收金額已變更，請重新整理後再試' };
    if (!toCents(row.outstanding)) return { status: 400, error: '這期沒有未收金額可以沖銷' };
    await tx.update(contractReceivables).set({
      writtenOffAmount: ((toCents(row.writtenOff) + toCents(row.outstanding)) / 100).toFixed(2), writtenOffReason: reason,
      writtenOffAt: new Date(), writtenOffBy: c.get('user')!.employeeId, updatedAt: new Date(),
    }).where(eq(contractReceivables.id, row.id!));
    return;
  }));
});

export default app;
