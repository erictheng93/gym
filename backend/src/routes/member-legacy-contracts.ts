import { Hono, type Context } from 'hono';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { contracts, db, employees, legacyContractDocuments as docs, members } from '../db/index.js';
import { requireRole, type AuthVariables, type TenantVariables } from '../middleware/index.js';
import { getStaffBranchIds, scopedMemberCondition } from '../middleware/staff-scope.js';
import { recordAuditEvent } from '../services/audit-context.js';
import { decryptField } from '../services/personal-data.js';
import { zValidator } from '../utils/member-validator.js';

type Env = { Variables: AuthVariables & TenantVariables };
const app = new Hono<Env>();
const path = '/:id/legacy-contracts';
const uuid = z.uuid().toLowerCase();
const memberParams = z.object({ id: uuid });
const documentParams = memberParams.extend({ docId: uuid });
const manager = requireRole('admin', 'manager');
const linkInput = z.object({ contractId: uuid.nullable(), reason: z.string().trim().min(1).max(500) });
const strokes = z.array(z.array(z.object({ x: z.number(), y: z.number() })).min(1)).min(1);
const summary = { id: docs.id, title: docs.title, signedAt: docs.signedAt, contractId: docs.contractId };
const contractFields = { id: contracts.id, contractNo: contracts.contractNo };

async function scope(c: Context<Env>, memberId: string) {
  const tenantId = c.get('tenantId')!;
  const branches = await getStaffBranchIds(c);
  const condition = await scopedMemberCondition(c, memberId, branches);
  if (!condition) return null;
  const [member] = await db.select({ branchId: members.branchId }).from(members).where(condition);
  if (!member) return null;
  return {
    branchId: member.branchId,
    documents: and(eq(docs.memberId, memberId), eq(docs.tenantId, tenantId)),
    contracts: and(eq(contracts.tenantId, tenantId), eq(contracts.memberId, memberId), inArray(contracts.branchId, branches)),
  };
}

function readSignature(id: string, stored: string) {
  try {
    return strokes.parse(JSON.parse(decryptField('legacy_contract_documents.signature:' + id, stored)));
  } catch {
    // Parsing errors can contain fragments of the signature.
    return null;
  }
}

app.get(path, zValidator('param', memberParams), async c => {
  const access = await scope(c, c.req.valid('param').id);
  if (!access) return c.json({ success: false, error: '會員不存在' }, 404);
  const rows = await db.select(summary).from(docs).where(access.documents).orderBy(desc(docs.signedAt), desc(docs.id));
  return c.json({ success: true, data: rows.map(({ contractId, ...row }) => ({ ...row, linked: !!contractId })) });
});

app.get(path + '/:docId', manager, zValidator('param', documentParams), async c => {
  c.header('Cache-Control', 'private, no-store');
  const { id: memberId, docId } = c.req.valid('param');
  const access = await scope(c, memberId);
  if (!access) return c.json({ success: false, error: '會員不存在' }, 404);
  const [row] = await db.select({
    ...summary, content: docs.content, signature: docs.signature, createdAt: docs.createdAt, updatedAt: docs.updatedAt,
    coachName: employees.fullName, linkReason: docs.linkReason, contract: contractFields,
  }).from(docs)
    .leftJoin(employees, and(eq(employees.id, docs.coachEmployeeId), eq(employees.tenantId, docs.tenantId)))
    .leftJoin(contracts, and(eq(contracts.id, docs.contractId), access.contracts))
    .where(and(access.documents, eq(docs.id, docId)));
  if (!row) return c.json({ success: false, error: '歷史合約不存在' }, 404);
  const { contractId, content: encrypted, signature, ...detail } = row;
  let content: string;
  try {
    content = decryptField('legacy_contract_documents.content:' + docId, encrypted);
  } catch {
    console.error('[Legacy contracts] Cannot decrypt document', docId);
    return c.json({ success: false, error: '歷史合約無法解密，請聯絡系統管理員' }, 500);
  }
  const data = { ...detail, content, signature: readSignature(docId, signature), linked: !!contractId };
  await db.transaction(tx => recordAuditEvent(tx, {
    action: 'read', resourceType: 'legacy_contract_documents', resourceId: docId,
    branchId: access.branchId, metadata: { memberId },
  }));
  return c.json({ success: true, data });
});

app.put(path + '/:docId/link', manager, zValidator('param', documentParams), zValidator('json', linkInput), async c => {
  const { id: memberId, docId } = c.req.valid('param');
  const { contractId, reason } = c.req.valid('json');
  const access = await scope(c, memberId);
  if (!access) return c.json({ success: false, error: '會員不存在' }, 404);
  const where = and(access.documents, eq(docs.id, docId));
  return db.transaction(async tx => {
    const [doc] = await tx.select({ contractId: docs.contractId }).from(docs).where(where).for('update');
    if (!doc) return c.json({ success: false, error: '歷史合約不存在' }, 404);
    if (!!doc.contractId === !!contractId) {
      return c.json({ success: false, error: '連結已變更，請關閉後重新開啟' }, 409);
    }
    let contract = null;
    if (contractId) {
      [contract] = await tx.select(contractFields).from(contracts).where(and(access.contracts, eq(contracts.id, contractId)));
      if (!contract) return c.json({ success: false, error: '請選擇這位會員的合約' }, 400);
    }
    await tx.update(docs).set({ contractId, linkReason: reason }).where(where);
    return c.json({ success: true, data: { linked: !!contractId, linkReason: reason, contract } });
  });
});

export default app;
