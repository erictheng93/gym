import { randomUUID } from 'node:crypto';
import { inArray } from 'drizzle-orm';
import { decryptField, encryptField } from '../../services/personal-data.js';
import { legacyContractDocuments as documents } from '../index.js';
import { LegacyImportError, sheetDate } from './common.js';
import { insertRows } from './insert.js';
import { taipeiDate, utc } from './source.js';
import type { ImportContext } from './types.js';
import { readTerm, titleSessions } from './wording.js';

type OldContract = { id: string; status: string; signedAt: string; customerId: string; coachId: string | null; packageId: string | null; templateId: string | null; createdAt: string; updatedAt: string };
type Text = { id: string; title: string; content: string; signature: string };
type SoldPackage = { id: string; customerId: string; sessions: number; purchasedOn: string; category: string };

const COLUMNS: (keyof OldContract)[] = ['id', 'status', 'signedAt', 'customerId', 'coachId', 'packageId', 'templateId', 'createdAt', 'updatedAt'];
const LINK_REASON = '匯入舊資料時，由店長在核對表確認';
// Texts and signatures are large: never hold them all.
const BATCH = 20;
const DAY = 86_400_000;

async function* textBatches(ctx: ImportContext, ids: string[]) {
  for (let start = 0; start < ids.length; start += BATCH) {
    yield await ctx.source.sql<Text[]>`select id, title, "contentSnapshot" as content, "signatureData" as signature from "Contract" where id in ${ctx.source.sql(ids.slice(start, start + BATCH))} order by id`;
  }
}

function holds(context: string, stored: string, original: string) {
  try { return decryptField(context, stored) === original; } catch { return false; }
}

/** Which package each old contract belongs to, and the end dates that follow. Only confirmed links count. */
export async function linkContracts(ctx: ImportContext, packages: SoldPackage[]) {
  const { refuse, review } = ctx;
  const rows = await ctx.source.rows<OldContract>('Contract', COLUMNS);
  const names = new Map((await ctx.source.rows<{ id: string; name: string }>('Customer', ['id', 'name'])).map(row => [row.id, row.name]));
  const terms = new Map<string, ReturnType<typeof readTerm> & { titleSessions: string }>();
  for await (const batch of textBatches(ctx, rows.map(row => row.id))) {
    for (const { id, title, content } of batch) terms.set(id, { ...readTerm(content), titleSessions: titleSessions(title) });
  }
  const ownedBy = (customerId: string) => packages.filter(item => item.customerId === customerId);
  const candidates = new Map(rows.map(row => [row.id, ownedBy(row.customerId).filter(item => item.sessions === terms.get(row.id)!.sessions
    && Math.abs(Date.parse(item.purchasedOn) - Date.parse(taipeiDate(row.signedAt))) <= 2 * DAY)]));
  const wanted = [...candidates.values()].flat();
  const suggestion = (id: string) => {
    const [only, ...more] = candidates.get(id)!;
    return only && !more.length && wanted.filter(item => item.id === only.id).length === 1 ? only.id : '';
  };
  const about = (row: OldContract) => {
    const { sessions, titleSessions: hint } = terms.get(row.id)!;
    return { name: names.get(row.customerId) ?? '', signed_on: taipeiDate(row.signedAt), sessions: String(sessions ?? ''), title_sessions: hint };
  };
  const confirmedPackage = review.sheet('contract-links.csv', ['name', 'signed_on', 'sessions', 'title_sessions', 'packages', 'suggested_package', 'confirmed_package'], rows.map(row =>
    ({ table: 'Contract', key: row.id, cells: { ...about(row), suggested_package: suggestion(row.id),
      packages: ownedBy(row.customerId).map(item => `${item.id} ${item.category} ${item.purchasedOn} ${item.sessions}堂`).join('; ') } })));
  const confirmedEnd = review.sheet('contract-terms.csv', ['name', 'signed_on', 'sessions', 'title_sessions', 'start_date', 'suggested_end_date', 'confirmed_end_date'],
    rows.filter(row => !terms.get(row.id)!.complete).map(row => {
      const { start = '', end = '' } = terms.get(row.id)!;
      return { table: 'Contract', key: row.id, cells: { ...about(row), start_date: start, suggested_end_date: end } };
    }));

  const byId = new Map(packages.map(item => [item.id, item]));
  const links = new Map<string, string>(), endsOf = new Map<string, Map<string, string>>();
  for (const row of rows) {
    const key = 'Contract:' + row.id;
    const answer = confirmedPackage('Contract', row.id, 'package'), item = byId.get(answer);
    const linked = item?.customerId === row.customerId;
    if (answer && !linked) refuse(`contract-links.csv ${key} confirmed_package：${item ? '是另一位學員的套票' : '沒有這張套票'}`);
    let end = terms.get(row.id)!.complete ? terms.get(row.id)!.end : undefined;
    if (!end) {
      const text = confirmedEnd('Contract', row.id, 'end_date');
      end = sheetDate(text);
      if (text && !end) refuse(`contract-terms.csv ${key} confirmed_end_date：不是有效日期`);
      else if (!text && linked) refuse(`contract-terms.csv ${key} confirmed_end_date：已連結套票，必須填寫`);
    }
    if (!linked) continue;
    links.set(row.id, answer);
    if (end) endsOf.set(answer, (endsOf.get(answer) ?? new Map<string, string>()).set(key, end));
  }
  for (const ends of endsOf.values()) if (new Set(ends.values()).size > 1) refuse([...ends.keys()].join('、') + ' 連結同一張套票，但期限不同');
  ctx.note('來源已指定套票，仍須在 contract-links.csv 確認', rows.filter(row => row.packageId).map(row => 'Contract:' + row.id));
  ctx.note('沒有連結套票的歷史合約', rows.filter(row => !links.has(row.id)).map(row => 'Contract:' + row.id));
  return { links, terms: new Map([...endsOf].map(([id, ends]) => [id, [...ends.values()][0]!])) };
}

/** Stores every contract word for word, encrypted, and proves it by reading each one back. */
export async function importContracts(ctx: ImportContext, memberOf: (customerId: string) => string | undefined, links: Map<string, string>) {
  const rows = new Map((await ctx.source.rows<OldContract>('Contract', COLUMNS)).map(row => [row.id, row]));
  const orphans: string[] = [], noCoach: string[] = [];
  for await (const batch of textBatches(ctx, [...rows.keys()])) {
    const added: { table: string; key: string; text: Text; values: typeof documents.$inferInsert & { id: string } }[] = [];
    for (const text of batch) {
      ctx.at('Contract', text.id);
      const key = 'Contract:' + text.id, { id: sourceId, ...data } = rows.get(text.id)!;
      const memberId = memberOf(data.customerId);
      const problems = [data.status !== 'SIGNED' && '的狀態不是已簽署', (!text.content || !text.signature) && '沒有內文或簽名', [...text.title].length > 255 && '的標題過長'].filter(Boolean);
      for (const problem of problems) ctx.refuse(`${key} ${problem}`);
      if (!memberId) orphans.push(key);
      if (problems.length || !memberId) { ctx.record({ table: 'Contract', key: sourceId, data, disposition: 'REVIEW' }); continue; }
      const id = randomUUID(), coachEmployeeId = data.coachId && ctx.target('User', data.coachId);
      if (data.coachId && !coachEmployeeId) noCoach.push(key);
      const contractId = ctx.target('Package', links.get(sourceId) ?? '');
      added.push({ table: 'Contract', key: sourceId, text, values: { id, tenantId: ctx.tenantId, memberId, contractId, linkReason: contractId ? LINK_REASON : null, coachEmployeeId: coachEmployeeId || null, title: text.title,
        content: encryptField('legacy_contract_documents.content:' + id, text.content), signature: encryptField('legacy_contract_documents.signature:' + id, text.signature),
        signedAt: utc(data.signedAt), createdAt: utc(data.createdAt), updatedAt: utc(data.updatedAt) } });
      ctx.record({ table: 'Contract', key: sourceId, data, disposition: 'IMPORTED', targetTable: 'legacy_contract_documents', targetId: id });
    }
    await insertRows(ctx, documents, added);
    const stored = new Map((await ctx.tx.select({ id: documents.id, content: documents.content, signature: documents.signature }).from(documents)
      .where(inArray(documents.id, added.map(row => row.values.id)))).map(row => [row.id, row]));
    for (const { key, text, values: { id } } of added) {
      ctx.at('Contract', key);
      const row = stored.get(id);
      if (!row || !holds('legacy_contract_documents.content:' + id, row.content, text.content)
        || !holds('legacy_contract_documents.signature:' + id, row.signature, text.signature)) throw new LegacyImportError(`Contract:${key} 加密後與來源不符`);
    }
  }
  if (orphans.length) ctx.refuse('歷史合約的會員沒有匯入：' + orphans.join('、'));
  ctx.note('歷史合約的教練沒有對應的員工，已留空', noCoach);
}
