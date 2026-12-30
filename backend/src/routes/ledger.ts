import { Hono, type Context } from 'hono';
import { and, eq, inArray, lte, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { paymentAmountSchema } from '../api-contracts/admin-writes.js';
import { db, ledgerEntries, LEDGER_CATEGORY, LEDGER_DIRECTION, LEDGER_STATUS, PAYMENT_METHOD } from '../db/index.js';
import { requireAuth, requireRole, requireTenant, type AuthVariables, type TenantVariables } from '../middleware/index.js';
import { getStaffBranchIds, invalidStaffBranch } from '../middleware/staff-scope.js';
import { recordExport } from '../services/audit-context.js';
import { EXPORT_ROW_LIMIT, generateCsv, generateExcel, ledgerColumns, translateLedger, translatePaymentMethod } from '../services/export.js';
import { runIdempotent } from '../services/idempotency.js';
import { localToday } from '../utils/report-dates.js';
import { zValidator } from '../utils/member-validator.js';

type Env = { Variables: AuthVariables & TenantVariables };
const app = new Hono<Env>();
app.use('*', requireAuth, requireTenant, requireRole('admin', 'manager'));

const categories = [...LEDGER_CATEGORY.INCOME, ...LEDGER_CATEGORY.EXPENSE] as const;
const filterSchema = z.object({
  branchId: z.uuid().optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  direction: z.enum([...LEDGER_DIRECTION, 'REFUND']).optional(),
  category: z.enum([...categories, 'CONTRACT_PAYMENT', 'CONTRACT_REFUND']).optional(),
  method: z.enum(PAYMENT_METHOD).optional(),
  status: z.enum(LEDGER_STATUS).optional(),
});
type Filters = z.infer<typeof filterSchema>;
const listSchema = filterSchema.extend({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

type LedgerRow = {
  source: 'LEDGER' | 'CONTRACT'; id: string; branchId: string; branchName: string; direction: string; category: string;
  amount: string; description: string | null; entryDate: string; paymentMethod: string; status: string; voidReason: string | null;
  contractId: string | null; contractNo: string | null; memberName: string | null;
};

/** Both sources as one relation, `rows`, limited to the caller's branches and the filters. */
function ledgerRows(branchIds: string[], { branchId, from, to, direction, category, method, status }: Filters): SQL {
  // An empty array matches nothing: a branch outside the caller's scope yields an empty list.
  const uuids = (ids: string[]) => sql`any(${`{${ids.join(',')}}`}::uuid[])`;
  const scope = uuids(branchIds.filter(id => !branchId || id === branchId.toLowerCase()));
  const visible = uuids(branchIds);
  const conditions = [
    from && sql`"entryDate" >= ${from}::date`,
    to && sql`"entryDate" <= ${to}::date`,
    direction && sql`direction = ${direction}`,
    category && sql`category = ${category}`,
    method && sql`"paymentMethod" = ${method}`,
    status && sql`status = ${status}`,
  ].filter(condition => !!condition) as SQL[];
  // Gateway orders (PENDING, FAILED) are not money received. Old gateway refunds are stored negative.
  return sql`(
    select * from (
      select 'LEDGER' as source, e.id, e.branch_id as "branchId", e.direction, e.category, e.amount, e.description,
        e.entry_date as "entryDate", e.payment_method as "paymentMethod", e.status, e.void_reason as "voidReason",
        null::uuid as "contractId", null as "contractNo", null as "memberName", e.created_at as "createdAt"
      from ledger_entries e where e.branch_id = ${scope}
      union all
      select 'CONTRACT', p.id, p.branch_id, p.type, case p.type when 'REFUND' then 'CONTRACT_REFUND' else 'CONTRACT_PAYMENT' end,
        abs(p.amount), p.notes, (p.payment_date at time zone 'Asia/Taipei')::date, p.payment_method,
        case p.status when 'COMPLETED' then 'CONFIRMED' else p.status end, null,
        p.contract_id, c.contract_no, m.full_name, p.created_at
      from payments p
      left join contracts c on c.id = p.contract_id and c.branch_id = ${visible}
      left join members m on m.id = p.member_id and m.branch_id = ${visible}
      where p.branch_id = ${scope} and p.status in ('COMPLETED', 'VOIDED')
    ) merged ${conditions.length ? sql`where ${sql.join(conditions, sql` and `)}` : sql``}
  ) rows`;
}

const listed = (rows: SQL, limit: number, offset = 0) => db.execute<LedgerRow>(sql`
  select rows.source, rows.id, rows."branchId", b.name as "branchName", rows.direction, rows.category, rows.amount, rows.description,
    to_char(rows."entryDate", 'YYYY-MM-DD') as "entryDate", rows."paymentMethod", rows.status, rows."voidReason",
    rows."contractId", rows."contractNo", rows."memberName"
  from ${rows} join branches b on b.id = rows."branchId"
  order by rows."entryDate" desc, rows."createdAt" desc, rows.id limit ${limit} offset ${offset}`);

app.get('/', zValidator('query', listSchema), async c => {
  const { page, limit, ...filters } = c.req.valid('query');
  const rows = ledgerRows(await getStaffBranchIds(c), filters);
  const [[count], data] = await Promise.all([
    db.execute<{ total: number }>(sql`select count(*)::int as total from ${rows}`),
    listed(rows, limit, (page - 1) * limit),
  ]);
  const total = count!.total;
  return c.json({ success: true, data, meta: { total, page, limit, totalPages: Math.ceil(total / limit) } });
});

app.get('/summary', zValidator('query', filterSchema), async c => {
  const sum = (condition: SQL) => sql`coalesce(sum(amount) filter (where ${condition}), 0)`;
  const [totals] = await db.execute<Record<string, string>>(sql`
    select *, "contractIncome" - "contractRefund" + "otherIncome" - expense as net from (select
      ${sum(sql`status = 'CONFIRMED' and category = 'CONTRACT_PAYMENT'`)} as "contractIncome",
      ${sum(sql`status = 'CONFIRMED' and category = 'CONTRACT_REFUND'`)} as "contractRefund",
      ${sum(sql`status = 'CONFIRMED' and source = 'LEDGER' and direction = 'INCOME'`)} as "otherIncome",
      ${sum(sql`status = 'CONFIRMED' and direction = 'EXPENSE'`)} as expense,
      ${sum(sql`status = 'PENDING' and direction = 'INCOME'`)} as "pendingIncome",
      ${sum(sql`status = 'PENDING' and direction = 'EXPENSE'`)} as "pendingExpense"
    from ${ledgerRows(await getStaffBranchIds(c), c.req.valid('query'))}) totals`);
  return c.json({ success: true, data: Object.fromEntries(Object.entries(totals!).map(([key, value]) => [key, Number(value)])) });
});

app.get('/export', zValidator('query', filterSchema.extend({ format: z.enum(['csv', 'xlsx']).default('csv') })), async c => {
  const { format, ...filters } = c.req.valid('query');
  const branchIds = await getStaffBranchIds(c);
  const rows = await listed(ledgerRows(branchIds, filters), EXPORT_ROW_LIMIT + 1);
  if (rows.length > EXPORT_ROW_LIMIT) {
    return c.json({ success: false, error: `資料超過 ${EXPORT_ROW_LIMIT.toLocaleString()} 筆，請縮小篩選範圍後再匯出` }, 413);
  }
  const data = rows.map(row => ({ ...row, direction: translateLedger(row.direction), category: translateLedger(row.category),
    status: translateLedger(row.status), paymentMethod: translatePaymentMethod(row.paymentMethod), amount: Number(row.amount) }));
  const file = format === 'xlsx' ? await generateExcel(ledgerColumns, data, '收支明細') : generateCsv(ledgerColumns, data);
  if (!file.success || !file.buffer) return c.json({ success: false, error: file.error || '匯出失敗' }, 500);
  await recordExport(c, 'ledger_entries', filters, data.length, branchIds);
  return new Response(new Uint8Array(file.buffer), { headers: {
    'Content-Type': format === 'xlsx' ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="${encodeURIComponent(`收支明細_${localToday()}`)}.${format}"`,
  } });
});

const matches = (direction: typeof LEDGER_DIRECTION[number], category: string) =>
  (LEDGER_CATEGORY[direction] as readonly string[]).includes(category);
const MISMATCH = { message: '分類與收支方向不符', path: ['category'] };
const FUTURE_ERROR = '已確認的收支日期不可晚於今天';
const fields = {
  direction: z.enum(LEDGER_DIRECTION),
  category: z.enum(categories),
  amount: paymentAmountSchema,
  description: z.string().trim().min(1, '請填寫說明').max(500, '說明最多 500 字'),
  entryDate: z.iso.date(),
  paymentMethod: z.enum(PAYMENT_METHOD),
};
const createSchema = z.object({ ...fields, branchId: z.uuid(), status: z.enum(['PENDING', 'CONFIRMED']).default('CONFIRMED') })
  .refine(entry => matches(entry.direction, entry.category), MISMATCH)
  .refine(entry => entry.status === 'PENDING' || entry.entryDate <= localToday(), { message: FUTURE_ERROR, path: ['entryDate'] });
const updateSchema = z.object({
  ...fields,
  status: z.literal('CONFIRMED'),
  // What the user saw: a confirmed entry is locked, so an edit that landed in between must not be confirmed unnoticed.
  expected: z.object({ amount: paymentAmountSchema, direction: z.enum(LEDGER_DIRECTION) }),
}).partial()
  .refine(({ expected: _, ...entry }) => Object.values(entry).some(value => value !== undefined), { message: '沒有要修改的內容' })
  .refine(({ expected, status, ...edits }) => status !== 'CONFIRMED' || expected || Object.values(edits).some(value => value !== undefined),
    { message: '請帶上畫面顯示的金額與收支方向', path: ['expected'] })
  // The direction decides which categories fit, so neither changes alone.
  .refine(entry => entry.direction && entry.category ? matches(entry.direction, entry.category) : !entry.direction && !entry.category, MISMATCH);
const voidSchema = z.object({
  reason: z.string().trim().min(1, '請填寫作廢原因').max(500, '作廢原因最多 500 字'),
  // What the user saw: a confirmation that landed in between must not be voided unnoticed.
  expectedStatus: z.enum(['PENDING', 'CONFIRMED']),
});

app.post('/', zValidator('json', createSchema), async c => {
  const data = c.req.valid('json');
  const tenantId = c.get('tenantId')!, user = c.get('user')!;
  if (!(await getStaffBranchIds(c)).includes(data.branchId.toLowerCase())) return invalidStaffBranch(c);
  return runIdempotent(c, `staff:${tenantId}:${user.id}`, data, async tx => {
    const [created] = await tx.insert(ledgerEntries)
      .values({ ...data, amount: data.amount.toFixed(2), tenantId, createdBy: user.employeeId }).returning();
    return c.json({ success: true, data: created }, 201);
  });
});

/** Changes the entry only while `condition` holds, so concurrent edits cannot both win. */
async function change(c: Context<Env>, id: string, values: Partial<typeof ledgerEntries.$inferInsert>, condition: SQL) {
  const missing = () => c.json({ success: false, error: '收支紀錄不存在' }, 404);
  const branchIds = await getStaffBranchIds(c);
  if (!z.uuid().safeParse(id).success || !branchIds.length) return missing();
  const owned = and(eq(ledgerEntries.id, id), eq(ledgerEntries.tenantId, c.get('tenantId')!), inArray(ledgerEntries.branchId, branchIds));
  const [updated] = await db.transaction(tx => tx.update(ledgerEntries).set({ ...values, updatedAt: new Date() })
    .where(and(owned, condition)).returning());
  if (updated) return c.json({ success: true, data: updated });
  const [current] = await db.select({ status: ledgerEntries.status, entryDate: ledgerEntries.entryDate }).from(ledgerEntries).where(owned);
  if (!current) return missing();
  if (values.status === 'CONFIRMED' && current.status === 'PENDING' && (values.entryDate ?? current.entryDate) > localToday()) return c.json({ success: false, error: FUTURE_ERROR }, 400);
  return c.json({ success: false, error: current.status === 'VOIDED' ? '這筆收支已作廢' : '這筆收支已變更，請重新整理後再試' }, 409);
}

app.patch('/:id', zValidator('json', updateSchema), async c => {
  const { amount, expected, ...data } = c.req.valid('json');
  const confirming = data.status === 'CONFIRMED';
  if (confirming && data.entryDate && data.entryDate > localToday()) return c.json({ success: false, error: FUTURE_ERROR }, 400);
  return change(c, c.req.param('id'), { ...data, ...(amount !== undefined && { amount: amount.toFixed(2) }) },
    and(eq(ledgerEntries.status, 'PENDING'), confirming && !data.entryDate ? lte(ledgerEntries.entryDate, localToday()) : undefined,
      expected && and(eq(ledgerEntries.amount, expected.amount.toFixed(2)), eq(ledgerEntries.direction, expected.direction)))!);
});

app.post('/:id/void', zValidator('json', voidSchema), async c => {
  const { reason, expectedStatus } = c.req.valid('json');
  return change(c, c.req.param('id'), { status: 'VOIDED', voidReason: reason }, eq(ledgerEntries.status, expectedStatus));
});

export default app;
