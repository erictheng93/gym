import { reservedClassCountsQuery } from '../services/booking.js';
import { displayPaymentStatus } from '../services/contract-receivables.js';
import { fileService } from '../services/files.js';
import { Hono } from 'hono';
import { zValidator } from '../utils/member-validator.js';
import { z } from 'zod';
import { db, contracts, membershipPlans } from '../db/index.js';
import { eq, and, desc, count, sql } from 'drizzle-orm';
import { memberAuthMiddleware, requireMember } from '../middleware/index.js';
import type { MemberVariables } from '../middleware/index.js';

// =============================================================================
// MEMBER CONTRACTS ROUTES
// =============================================================================
// Read-only list of the member's own contracts for member-app.
// Endpoints: GET /
//
// There is deliberately NO member self-service pause/resume here: pausing a
// contract changes its end date and is a staff-only flow (see routes/contracts.ts).
// Staff-internal fields (notes, signatures, createdBy, branch/tenant ids) are not exposed.

const app = new Hono<{ Variables: MemberVariables }>();

app.use('*', memberAuthMiddleware);
app.use('*', requireMember);

const listQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

app.get('/', zValidator('query', listQuerySchema), async (c) => {
  const memberInfo = c.get('member')!;
  const { page, limit } = c.req.valid('query');
  const offset = (page - 1) * limit;

  const scope = and(
    eq(contracts.memberId, memberInfo.id),
    eq(contracts.tenantId, memberInfo.tenantId),
  );

  const [[{ total }], rows] = await Promise.all([
    db.select({ total: count(contracts.id) }).from(contracts).where(scope),
    db
      .select({
        id: contracts.id,
        contractNo: contracts.contractNo,
        hasSignedPdf: sql<boolean>`${contracts.contractPdf} IS NOT NULL`,
        status: contracts.status,
        startDate: contracts.startDate,
        endDate: contracts.endDate,
        remainingCounts: contracts.remainingCounts,
        availableCounts: sql<number | null>`case when ${membershipPlans.planType} = 'COUNT_BASED'
          then greatest(0, coalesce(${contracts.remainingCounts}, 0) - (${reservedClassCountsQuery(db, contracts.id)}))::int end`,
        totalAmount: contracts.totalAmount,
        paidAmount: contracts.paidAmount,
        paymentStatus: contracts.paymentStatus,
        displayPaymentStatus,
        planName: membershipPlans.name,
        planType: membershipPlans.planType,
        groupSize: membershipPlans.groupSize,
        includesGroupClasses: membershipPlans.includesGroupClasses,
        totalCounts: contracts.soldCounts,
      })
      .from(contracts)
      .leftJoin(membershipPlans, eq(contracts.planId, membershipPlans.id))
      .where(scope)
      .orderBy(desc(contracts.startDate), desc(contracts.id))
      .limit(limit)
      .offset(offset),
  ]);

  return c.json({
    success: true,
    data: {
      contracts: rows.map((r) => ({
        ...r,
        totalCounts: r.planType === 'COUNT_BASED' ? r.totalCounts : null,
        usedCounts: r.planType === 'COUNT_BASED' && r.totalCounts !== null ? Math.max(0, r.totalCounts - (r.remainingCounts ?? 0)) : null,
        totalAmount: Number(r.totalAmount),
        paidAmount: Number(r.paidAmount),
      })),
      pagination: {
        total: Number(total),
        page,
        limit,
        totalPages: Math.ceil(Number(total) / limit),
      },
    },
  });
});

app.get('/:id/pdf', async (c) => {
  const member = c.get('member')!;
  const id = c.req.param('id');
  if (!z.string().uuid().safeParse(id).success) return c.json({ success: false, error: '查無已簽署合約' }, 404);
  const [contract] = await db.select({ archive: contracts.contractPdf })
    .from(contracts).where(and(eq(contracts.id, id), eq(contracts.memberId, member.id), eq(contracts.tenantId, member.tenantId)));
  if (!contract?.archive) return c.json({ success: false, error: '查無已簽署合約' }, 404);
  const pdf = await fileService.getContent(contract.archive, member.tenantId);
  if (!pdf || pdf.mimeType !== 'application/pdf') return c.json({ success: false, error: '暫時無法讀取合約 PDF' }, 503);
  return new Response(new Uint8Array(pdf.data), { headers: { 'Content-Type': 'application/pdf',
    'Content-Disposition': `attachment; filename="contract-${id}.pdf"`, 'Cache-Control': 'private, no-store' } });
});

export default app;
