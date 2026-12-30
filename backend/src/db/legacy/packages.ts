import { randomUUID } from 'node:crypto';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { DbTransaction } from '../../services/contract-payment.js';
import { addDays } from '../../utils/report-dates.js';
import { contracts, members, membershipPlans } from '../index.js';
import { importContracts, linkContracts } from './contracts.js';
import { insertRows } from './insert.js';
import { datePart, taipeiDate, utc } from './source.js';
import type { Importer, ImportContext } from './types.js';
import { groupSizeOf, MEMBERSHIP_MONTHS, normalize } from './wording.js';

type OldPackage = { id: string; totalPrice: number; totalSessions: number; remainingSessions: number; singleSessionValue: number; packageType: string; status: string;
  purchaseDate: string; customerId: string; courseDictionaryId: string | null; isLegacy: boolean; salesCoachId: string | null };
type OldCourse = { id: string; name: string; type: string; defaultPrice: number | null; defaultCoachCut: number | null; isActive: boolean; createdAt: string; updatedAt: string };
// The password and ID number are deliberately not read.
type OldMembership = { id: string; type: string; startDate: string; endDate: string; price: number; paymentMethod: string | null; notes: string | null; status: string; customerId: string | null;
  createdAt: string; updatedAt: string; memberName: string; memberPhone: string | null; dateOfBirth: string | null; emergencyContact: string | null; emergencyPhone: string | null; address: string | null;
  branchId: string | null; email: string | null };

type Member = { id: string; code: string; branchId: string; isNew: boolean };
type Plan = Pick<typeof membershipPlans.$inferInsert, 'name' | 'planType' | 'groupSize' | 'durationMonths' | 'includesGroupClasses' | 'allowPause' | 'allowTransfer'> & { code: string };
/** A row that becomes a contract; plan and number follow once all of them are known. */
type Sale = { table: string; key: string; data: Record<string, unknown>; plan: Plan;
  values: Omit<typeof contracts.$inferInsert, 'id' | 'tenantId' | 'contractNo' | 'planId' | 'paymentStatus'> };

const PACKAGE_STATUS = new Map<string, 'ACTIVE' | 'EXPIRED' | 'CANCELLED'>([['Active', 'ACTIVE'], ['Depleted', 'EXPIRED'], ['Closed', 'EXPIRED'], ['Refunded', 'CANCELLED']]);

/** now() is the start of the transaction, so only rows inserted by this run have it. */
const isNew = sql<boolean>`(${members.createdAt} = now())`;

/** The next free number of an OLD- contract. Contract numbers are unique across all gyms. */
export async function nextOldContractNumber(tx: DbTransaction) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('OLD-'), hashtext('contract_no'))`);
  const [row] = await tx.select({ next: sql<number>`(coalesce(max(substring(${contracts.contractNo} from 5)::numeric), 0) + 1)::int` })
    .from(contracts).where(sql`${contracts.contractNo} ~ '^OLD-[0-9]+$'`);
  return row!.next;
}

/** The end date of a package still in use. A grace period after the cutover is undecided, which blocks --commit. */
const activeEndDate = (originalEndDate: string, _cutover: string) => originalEndDate;

/** Old amounts are floating point; undefined when cents cannot hold one exactly. */
function toAmount(value: number) {
  const amount = value.toFixed(2);
  return value >= 0 && value < 1e10 && Number(amount) === value ? amount : undefined;
}

async function readPackages(ctx: ImportContext, memberOf: Map<string, Member>) {
  const { source, refuse, note } = ctx;
  const rows = (await source.rows<OldPackage>('Package', ['id', 'totalPrice', 'totalSessions', 'remainingSessions', 'singleSessionValue', 'packageType', 'status', 'purchaseDate', 'customerId',
    'courseDictionaryId', 'isLegacy', 'salesCoachId'])).sort((a, b) => a.purchaseDate.localeCompare(b.purchaseDate));
  const dictionary = await source.rows<OldCourse>('CourseDictionary', ['id', 'name', 'type', 'defaultPrice', 'defaultCoachCut', 'isActive', 'createdAt', 'updatedAt']);
  for (const { id, ...data } of dictionary) ctx.record({ table: 'CourseDictionary', key: id, data, disposition: 'ARCHIVED' });
  const personal = new Set(dictionary.filter(course => course.type === 'PERSONAL').map(course => normalize(course.name)));
  const names = new Map(dictionary.map(course => [course.id, course.name]));
  const categoryOf = (row: OldPackage) => normalize(names.get(row.courseDictionaryId ?? '') ?? row.packageType);

  const categories = [...new Set(rows.map(categoryOf))].sort();
  const sizes = new Map(categories.map(category => [category, groupSizeOf(category, personal)]));
  const unknown = categories.filter(category => !sizes.get(category));
  const confirmed = ctx.review.sheet('package-types.csv', ['confirmed_group_size'], unknown.map(category => ({ table: 'Package', key: category, cells: {} })));
  for (const category of unknown) {
    const answer = confirmed('Package', category, 'group_size');
    if (/^[1-4]$/.test(answer)) sizes.set(category, Number(answer));
    else refuse(`package-types.csv Package:${category} confirmed_group_size：${answer ? '只能填 1 到 4' : '未填寫'}`);
  }
  if (categories.length) note('套票類別的上課人數：' + categories.map(category => `${category} ${sizes.get(category) ?? '未定'}`).join('、'));

  const { links, terms } = await linkContracts(ctx, rows.map(row => ({ id: row.id, customerId: row.customerId, sessions: row.totalSessions, purchasedOn: taipeiDate(row.purchaseDate), category: categoryOf(row) })));
  const sales: Sale[] = [];
  const held = { sold: 0, remaining: 0 }, orphans: string[] = [], leftOver: string[] = [], shared: string[] = [], noSeller: string[] = [];
  let dropped = 0;
  for (const row of rows) {
    const { id, ...data } = row, key = 'Package:' + id;
    ctx.at('Package', id);
    const { totalSessions: sold, remainingSessions: remaining } = data;
    const status = PACKAGE_STATUS.get(data.status), totalAmount = toAmount(data.totalPrice), member = memberOf.get(data.customerId);
    const category = categoryOf(row), groupSize = sizes.get(category);
    const countable = sold >= 0 && remaining >= 0 && remaining <= sold;
    if (!status) refuse(`${key} 的狀態無法對應`);
    if (!countable) refuse(`${key} 的堂數是負數，或剩餘大於售出`);
    if (totalAmount === undefined) refuse(`${key} 的金額是負數，或超過兩位小數`);
    if (!member) orphans.push(key);
    const startDate = taipeiDate(data.purchaseDate);
    // A confirmed contract decides, even where it differs from a week per session.
    const originalEndDate = terms.get(id) ?? addDays(startDate, sold * 7);
    if (terms.has(id) && originalEndDate < startDate) refuse(`${key} 連結的歷史合約期限早於購買日`);
    if (!status || !countable || totalAmount === undefined || !member || !groupSize || (terms.has(id) && originalEndDate < startDate)) {
      held.sold += sold;
      held.remaining += remaining;
      ctx.record({ table: 'Package', key: id, data, disposition: 'REVIEW' });
      continue;
    }
    const active = status === 'ACTIVE';
    if (!active && remaining) {
      dropped += remaining;
      leftOver.push(`${key} 剩 ${remaining} 堂`);
    }
    if (active && groupSize > 1) shared.push(key);
    const salesPersonId = data.salesCoachId && ctx.target('User', data.salesCoachId);
    if (data.salesCoachId && !salesPersonId) noSeller.push(key);
    sales.push({ table: 'Package', key: id, data,
      // The signed old contracts allow both.
      plan: { code: 'OLD-P' + String(categories.indexOf(category) + 1).padStart(2, '0'), name: `舊制 ${category}`.slice(0, 100), planType: 'COUNT_BASED', groupSize, allowPause: true, allowTransfer: true },
      values: { memberId: member.id, branchId: member.branchId, salesPersonId: salesPersonId || null, status, signDate: startDate, startDate, originalEndDate,
        endDate: active ? activeEndDate(originalEndDate, ctx.cutover) : originalEndDate, soldCounts: sold, remainingCounts: active ? remaining : 0, totalAmount,
        createdAt: utc(data.purchaseDate) } });
  }
  if (orphans.length) refuse('套票的會員沒有匯入：' + orphans.join('、'));
  if (sales.some(sale => sale.values.status === 'ACTIVE')) refuse('有效套票的到期日規則未定');
  note('已結束但仍有剩餘堂數，合約的剩餘記為 0', leftOver);
  note('使用中的小班套票，請店長確認夥伴', shared);
  note('套票的銷售人員沒有對應的員工，已留空', noSeller);
  return { sales, held, dropped, links };
}

/** Every session of the source must be in a contract, dropped with an ended package, or held back. */
async function reconcileSessions(ctx: ImportContext, planIds: string[], { held, dropped }: { held: { sold: number; remaining: number }; dropped: number }) {
  const [old] = await ctx.source.sql<{ sold: number; remaining: number }[]>`
    select coalesce(sum("totalSessions"), 0)::float8 as sold, coalesce(sum("remainingSessions"), 0)::float8 as remaining from "Package"`;
  const [imported] = await ctx.tx.select({ sold: sql<number>`coalesce(sum(${contracts.soldCounts}), 0)::float8`, remaining: sql<number>`coalesce(sum(${contracts.remainingCounts}), 0)::float8` })
    .from(contracts).where(inArray(contracts.planId, planIds));
  if (old!.sold !== imported!.sold + held.sold || old!.remaining !== imported!.remaining + dropped + held.remaining) ctx.refuse('套票的售出或剩餘堂數合計與來源不符');
  ctx.note(`套票堂數：來源售出 ${old!.sold}、剩餘 ${old!.remaining}；匯入售出 ${imported!.sold}、剩餘 ${imported!.remaining}；已結束而歸零 ${dropped}；暫不匯入售出 ${held.sold}、剩餘 ${held.remaining}`);
  const differing = await ctx.source.sql<{ id: string }[]>`
    select c.id from "Customer" c left join (select "customerId", sum("totalSessions") as sold, sum("remainingSessions") as remaining from "Package" group by 1) p on p."customerId" = c.id
    where c."totalSessions" <> coalesce(p.sold, 0) or c."remainingSessions" <> coalesce(p.remaining, 0) order by c.id`;
  ctx.note('舊系統的學員堂數與套票合計不一致', differing.map(row => 'Customer:' + row.id));
}

async function readMemberships(ctx: ImportContext, memberOf: Map<string, Member>, members: Member[]) {
  const { refuse } = ctx;
  const rows = (await ctx.source.rows<OldMembership>('Membership', ['id', 'type', 'startDate', 'endDate', 'price', 'paymentMethod', 'notes', 'status', 'customerId', 'createdAt', 'updatedAt',
    'memberName', 'memberPhone', 'dateOfBirth', 'emergencyContact', 'emergencyPhone', 'address', 'branchId', 'email'])).sort((a, b) => a.startDate.localeCompare(b.startDate));
  // The old status stays ACTIVE long after the end, so only the date counts.
  const isValid = (row: OldMembership) => datePart(row.endDate) >= ctx.cutover;
  const wanted = rows.filter(row => row.customerId || isValid(row));
  const confirmedMember = ctx.review.sheet('memberships.csv', ['name', 'phone', 'birthday', 'type', 'start_date', 'end_date', 'confirmed_member'], wanted.filter(row => !row.customerId).map(row =>
    ({ table: 'Membership', key: row.id, cells: { name: row.memberName, phone: row.memberPhone ?? '', birthday: row.dateOfBirth ? datePart(row.dateOfBirth) : '', type: row.type,
      start_date: datePart(row.startDate), end_date: datePart(row.endDate) } })));
  const months = new Map<string, number | undefined>(wanted.map(row => [row.type, MEMBERSHIP_MONTHS.get(row.type)]));
  const unknown = [...months].filter(([, known]) => !known).map(([type]) => type).sort();
  const confirmedMonths = ctx.review.sheet('membership-types.csv', ['confirmed_months'], unknown.map(type => ({ table: 'Membership', key: type, cells: {} })));
  for (const type of unknown) {
    const answer = confirmedMonths('Membership', type, 'months');
    if (/^[1-9]\d?$/.test(answer)) months.set(type, Number(answer));
    else refuse(`membership-types.csv Membership:${type} confirmed_months：${answer ? '不是有效的月數' : '未填寫'}`);
  }

  const sales: Sale[] = [], orphans: string[] = [];
  for (const row of rows) {
    const { id, ...data } = row, key = 'Membership:' + id;
    ctx.at('Membership', id);
    if (!row.customerId && !isValid(row)) { ctx.record({ table: 'Membership', key: id, data, disposition: 'ARCHIVED' }); continue; }
    let member = memberOf.get(row.customerId ?? '');
    if (row.customerId && !member) orphans.push(key);
    if (!row.customerId) {
      const answer = confirmedMember('Membership', id, 'member');
      // The codes of members created by this run are not known to anyone yet, so entering one is a mistake.
      member = memberOf.get(answer) ?? members.find(existing => !existing.isNew && existing.code === answer.toUpperCase());
      if (!member) refuse(`memberships.csv ${key} confirmed_member：${answer ? '沒有這位會員' : '未填寫'}`);
    }
    const totalAmount = toAmount(row.price), durationMonths = months.get(row.type);
    if (totalAmount === undefined) refuse(`${key} 的金額是負數，或超過兩位小數`);
    const startDate = datePart(row.startDate), endDate = datePart(row.endDate);
    if (endDate < startDate) refuse(`${key} 的到期日早於起始日`);
    const branchId = row.branchId ? ctx.target('Branch', row.branchId) : member?.branchId;
    if (row.branchId && !branchId) refuse(`${key} 的分店沒有匯入`);
    if (!member || !durationMonths || totalAmount === undefined || !branchId || endDate < startDate) {
      ctx.record({ table: 'Membership', key: id, data, disposition: 'REVIEW' });
      continue;
    }
    sales.push({ table: 'Membership', key: id, data,
      plan: { code: 'OLD-M' + String(durationMonths).padStart(2, '0'), name: `舊制會籍 ${durationMonths} 個月`, planType: 'TIME_BASED', durationMonths, includesGroupClasses: false },
      values: { memberId: member.id, branchId, status: isValid(row) ? 'ACTIVE' : 'EXPIRED', startDate, originalEndDate: endDate, endDate, totalAmount, createdAt: utc(row.createdAt) } });
  }
  if (orphans.length) refuse('會籍的會員沒有匯入：' + orphans.join('、'));
  return sales;
}

async function insertSales(ctx: ImportContext, sales: Sale[]) {
  const { tx, tenantId } = ctx;
  const plans = new Map<string, { table: string; key: string; values: typeof membershipPlans.$inferInsert & { id: string } }>();
  for (const { table, key, plan } of sales) {
    if (!plans.has(plan.code)) plans.set(plan.code, { table, key, values: { id: randomUUID(), tenantId, price: '0', isActive: false, ...plan } });
  }
  await insertRows(ctx, membershipPlans, [...plans.values()]);
  const first = await nextOldContractNumber(tx);
  const rows = sales.map(({ table, key, plan, values }, i) => ({ table, key, values: { ...values, id: randomUUID(), tenantId, planId: plans.get(plan.code)!.values.id,
    contractNo: 'OLD-' + String(first + i).padStart(6, '0'), paymentStatus: Number(values.totalAmount) ? 'UNPAID' as const : 'PAID' as const } }));
  await insertRows(ctx, contracts, rows);
  sales.forEach(({ table, key, data }, i) => ctx.record({ table, key, data, disposition: 'IMPORTED', targetTable: 'contracts', targetId: rows[i]!.values.id }));
  return [...plans.values()].map(plan => plan.values.id);
}

/** C07 for members created by this run. Members the gym already had are only ever raised, and never out of a manual suspension. */
async function settleMemberStatus({ tx, tenantId }: ImportContext, planIds: string[]) {
  const bought = tx.select({ memberId: contracts.memberId, active: sql<boolean>`bool_or(${contracts.status} = 'ACTIVE')`.as('active') })
    .from(contracts).where(inArray(contracts.planId, planIds)).groupBy(contracts.memberId).as('bought');
  await tx.update(members).set({ status: sql`case when ${bought.active} then 'ACTIVE' else 'EXPIRED' end` }).from(bought)
    .where(and(eq(members.tenantId, tenantId), eq(members.id, bought.memberId),
      sql`(${isNew} or (${bought.active} and ${members.status} not in ('SUSPENDED', 'BANNED')))`));
}
async function run(ctx: ImportContext) {
  const all: Member[] = await ctx.tx.select({ id: members.id, code: members.memberCode, branchId: members.branchId, isNew }).from(members).where(eq(members.tenantId, ctx.tenantId));
  const byId = new Map(all.map(member => [member.id, member]));
  const memberOf = new Map<string, Member>();
  for (const { id } of await ctx.source.rows<{ id: string }>('Customer', ['id'])) {
    const member = byId.get(ctx.target('Customer', id) ?? '');
    if (member) memberOf.set(id, member);
  }
  const { sales, links, ...rest } = await readPackages(ctx, memberOf);
  const planIds = await insertSales(ctx, [...sales, ...await readMemberships(ctx, memberOf, all)]);
  await reconcileSessions(ctx, planIds, rest);
  await importContracts(ctx, key => memberOf.get(key)?.id, links);
  await settleMemberStatus(ctx, planIds);
}

export const packages: Importer = {
  tables: ['CourseDictionary', 'Package', 'Membership', 'Contract'],
  targets: ['membership_plans', 'contracts', 'legacy_contract_documents', 'members'],
  run,
};
