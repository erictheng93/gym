import { randomUUID } from 'node:crypto';
import { recordExport } from '../services/audit-context.js';
import { idNumberSchema, maskIdNumber } from '../services/member-id-number.js';
import { decryptField, encryptField } from '../services/personal-data.js';
import { instructorsAt, memberBranchIds, otherBranchError } from '../services/branch-memberships.js';
import type { DbTransaction } from '../services/contract-payment.js';
import { cancelFutureGroupBookings, lockGroupBookingSessions } from '../services/booking.js';
import { lockMemberBookings } from '../services/booking-reservations.js';
import { NEW_MEMBER_STATUS, MANUAL_ACTIVATION_ERROR } from '../services/member-status.js';
import { nextMemberCode } from '../services/member-code.js';
import { invalidStaffBranch, getStaffBranchIds, getStaffBranches, requireNonCoachStaff } from '../middleware/staff-scope.js';
import { claimMemberPhone, contactPhoneSchema, isPhoneTakenError, normalizeMemberPhone, normalizedPhoneColumn } from '../services/member-phone.js';
import { invalidateAuthChecks } from '../services/auth-cache.js';
import { localToday } from '../utils/report-dates.js';
import { Hono } from 'hono';
import { zValidator } from '../utils/member-validator.js';
import { z } from 'zod';
import { db, members, memberBranches, branches, memberCredentials, contracts, membershipPlans, employees, jobTitles, coachMemberAssignments, MEMBER_STATUS } from '../db/index.js';
import { eq, ne, and, or, ilike, sql, desc, asc, inArray, isNull, isNotNull } from 'drizzle-orm';
import { isCoachJobTitle } from '../services/coach-jwt.js';
import { requireAuth, requireRole, requireTenant } from '../middleware/index.js';
import type { AuthVariables, TenantVariables } from '../middleware/index.js';
import { CONTRACT_RETURNING } from '../services/contract-resume.js';
import { validSalesPerson } from './contracts.js';
import { EXPORT_ROW_LIMIT, exportIds, generateExcel, generateCsv, membersColumns, translateStatus, translateGender } from '../services/export.js';

const app = new Hono<{ Variables: AuthVariables & TenantVariables }>();

const MEMBER_RETURNING = {
  id: members.id,
  memberCode: members.memberCode,
  fullName: members.fullName,
  phone: members.phone,
  email: members.email,
  gender: members.gender,
  birthday: members.birthday,
  idNumber: members.idNumber,
  address: members.address,
  emergencyContact: members.emergencyContact,
  emergencyPhone: members.emergencyPhone,
  branchId: members.branchId,
  salesPersonId: members.salesPersonId,
  status: members.status,
  joinDate: members.joinDate,
  tags: members.tags,
  notes: members.notes,
  avatar: members.avatar,
  height: members.height,
  createdAt: members.createdAt,
  updatedAt: members.updatedAt,
  tenantId: members.tenantId,
};

function memberResponse<T extends { id: string; idNumber: string | null }>(member: T, role?: string) {
  if (member.idNumber === null) return member;
  try {
    const value = decryptField('members.id_number:' + member.id, member.idNumber);
    return { ...member, idNumber: role === 'admin' || role === 'manager' ? value : maskIdNumber(value) };
  } catch {
    console.warn('[Members] Cannot decrypt ID number', member.id);
    return { ...member, idNumber: '****' };
  }
}

const MEMBER_CONTRACT_SELECT = {
  id: contracts.id,
  contractNo: contracts.contractNo,
  memberId: contracts.memberId,
  planId: contracts.planId,
  branchId: contracts.branchId,
  salesPersonId: contracts.salesPersonId,
  status: contracts.status,
  signDate: contracts.signDate,
  startDate: contracts.startDate,
  originalEndDate: contracts.originalEndDate,
  endDate: contracts.endDate,
  soldCounts: contracts.soldCounts,
  remainingCounts: contracts.remainingCounts,
  totalAmount: contracts.totalAmount,
  paidAmount: contracts.paidAmount,
  paymentStatus: contracts.paymentStatus,
  digitalSignature: contracts.digitalSignature,
  contractPdf: contracts.contractPdf,
  termsAccepted: contracts.termsAccepted,
  notes: contracts.notes,
  createdBy: contracts.createdBy,
  createdAt: contracts.createdAt,
  updatedAt: contracts.updatedAt,
  tenantId: contracts.tenantId,
};

const COUNT_SELECT = {
  count: sql<number>`count(*)`,
};

const MEMBER_EXPORT_SELECT = {
  memberCode: members.memberCode,
  fullName: members.fullName,
  phone: members.phone,
  email: members.email,
  gender: members.gender,
  status: members.status,
  joinDate: members.joinDate,
  branchId: members.branchId,
};

const MEMBER_ID_SELECT = {
  id: members.id,
};

const MEMBER_BRANCH_SELECT = {
  id: members.id,
  branchId: members.branchId,
};

const MEMBER_CONTRACT_WITH_PLAN_SELECT = {
  contract: CONTRACT_RETURNING,
  plan: {
    id: membershipPlans.id,
    name: membershipPlans.name,
    planType: membershipPlans.planType,
    includesGroupClasses: membershipPlans.includesGroupClasses,
  },
};

app.use('*', requireAuth);
app.use('*', requireTenant, requireNonCoachStaff);

const memberParams = z.object({ id: z.uuid().toLowerCase() });
const createMemberSchema = z.object({
  idNumber: idNumberSchema,
  fullName: z.string().trim().min(2, '姓名至少 2 個字元').max(100, '姓名最多 100 個字元'),
  phone: contactPhoneSchema.or(z.literal('')).nullable().optional(),
  email: z.string().email().optional().nullable(),
  branchId: z.string().uuid(),
  status: z.enum(MEMBER_STATUS).optional(),
  joinDate: z.string().optional(),
  salesPersonId: z.string().uuid().optional().nullable(),
  gender: z.enum(['MALE', 'FEMALE', 'OTHER']).optional().nullable(),
  birthday: z.string().optional().nullable(),
  address: z.string().optional().nullable(),
  emergencyContact: z.string().optional().nullable(),
  emergencyPhone: contactPhoneSchema.or(z.literal('')).nullish(),
  height: z.number().min(50).max(300).optional().nullable(),
  tags: z.array(z.string()).optional(),
  notes: z.string().optional().nullable(),
});

const INVALID_SALES_PERSON = { success: false, error: '請選擇可管理分店的在職銷售人員' } as const;

const restrictedStatus = (status: string | undefined) => status === 'BANNED' || status === 'SUSPENDED';

const updateMemberSchema = createMemberSchema.partial();

const querySchema = z.object({
  page: z.coerce.number().min(1).default(1),
  limit: z.coerce.number().min(1).max(100).default(20),
  search: z.string().optional(),
  missingPhone: z.literal('1').optional(),
  branchId: z.string().uuid().optional(),
  status: z.enum(MEMBER_STATUS).optional(),
  sortBy: z.enum(['fullName', 'memberCode', 'joinDate', 'dateCreated']).default('dateCreated'),
  sortOrder: z.enum(['asc', 'desc']).default('desc'),
});

function memberFilter(tenantId: string, branchIds: string[], branchId?: string, status?: string, search?: string, missingPhone?: '1') {
  const pattern = `%${search}%`;
  const phone = search ? normalizeMemberPhone(search) : '';
  return and(
    eq(members.tenantId, tenantId),
    branchId ? eq(members.branchId, branchId) : inArray(members.branchId, branchIds),
    // Older imports may contain punctuation that phone normalization preserves, e.g. '+./'.
    missingPhone ? or(isNull(members.normalizedPhone), sql`${members.normalizedPhone} ~ '^[[:punct:]]+$'`) : undefined,
    status ? eq(members.status, status.toUpperCase() as typeof MEMBER_STATUS[number]) : undefined,
    search ? or(ilike(members.fullName, pattern), ilike(members.memberCode, pattern),
      ilike(members.phone, pattern), /^\+?\d+$/.test(phone) ? ilike(normalizedPhoneColumn, `%${phone}%`) : undefined,
      ilike(members.email, pattern)) : undefined,
  );
}

app.get('/', zValidator('query', querySchema), async (c) => {
  const { page, limit, search, branchId, status, missingPhone, sortBy, sortOrder } = c.req.valid('query');
  const offset = (page - 1) * limit;

  const branchIds = await getStaffBranchIds(c);

  if (branchIds.length === 0) {
    return c.json({ success: true, data: [], meta: { total: 0, page, limit, totalPages: 0 } });
  }

  if (branchId && !branchIds.includes(branchId.toLowerCase())) {
    return c.json({ success: true, data: [], meta: { total: 0, page, limit, totalPages: 0 } });
  }

  const baseCondition = memberFilter(c.get('tenantId')!, branchIds, branchId, status, search, missingPhone);

  const sortColumn = {
    fullName: members.fullName,
    memberCode: members.memberCode,
    joinDate: members.joinDate,
    dateCreated: members.createdAt,
  }[sortBy];

  const orderBy = sortOrder === 'asc' ? asc(sortColumn) : desc(sortColumn);

  const [[countResult], result] = await Promise.all([
    db
      .select(COUNT_SELECT)
      .from(members)
      .where(baseCondition),
    db
      .select(MEMBER_RETURNING)
      .from(members)
      .where(baseCondition)
      .orderBy(orderBy, members.id)
      .limit(limit)
      .offset(offset),
  ]);

  const total = Number(countResult?.count || 0);

  return c.json({
    success: true,
    data: c.get('user')?.role === 'marketing'
      ? result.map(({ id, memberCode, branchId, status, joinDate }) => ({ id, memberCode, branchId, status, joinDate }))
      : result.map(member => memberResponse(member)),
    pagination: {
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    },
  });
});

// -----------------------------------------------------------------------------
// GET /api/members/export - Export Members List
// -----------------------------------------------------------------------------

app.get('/export', requireRole('admin', 'manager'), zValidator('query', querySchema.pick({ missingPhone: true })), async (c) => {
  const { missingPhone } = c.req.valid('query');
  const ids = exportIds.safeParse(c.req.query('ids'));
  if (!ids.success) return c.json({ success: false, error: '選取資料無效' }, 400);
  const { branchId, status, search, format = 'csv' } = c.req.query();

  const tenantBranches = await getStaffBranches(c);
  const branchIds = tenantBranches.map(b => b.id);
  const branchMap = new Map(tenantBranches.map(b => [b.id, b.name]));

  const auditExport = (count: number) => recordExport(c, 'members', { branchId, status, search, missingPhone, ids: ids.data }, count, branchIds);

  if (branchIds.length === 0 || (branchId && !branchIds.includes(branchId.toLowerCase()))) {
    const result = generateCsv(membersColumns, []);
    await auditExport(0);
    return new Response(result.buffer, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="members.csv"`,
      },
    });
  }

  const baseCondition = and(memberFilter(c.get('tenantId')!, branchIds, branchId, status, search, missingPhone),
    ids.data ? inArray(members.id, ids.data) : undefined);

  const result = await db
    .select(MEMBER_EXPORT_SELECT)
    .from(members)
    .where(baseCondition)
    .orderBy(desc(members.createdAt))
    .limit(EXPORT_ROW_LIMIT + 1);

  if (result.length > EXPORT_ROW_LIMIT) {
    return c.json({ success: false, error: `資料超過 ${EXPORT_ROW_LIMIT.toLocaleString()} 筆，請縮小篩選範圍後再匯出` }, 413);
  }

  const exportData = new Array(result.length);
  for (let i = 0; i < result.length; i++) {
    const m = result[i]!;
    exportData[i] = {
      memberCode: m.memberCode || '',
      fullName: m.fullName || '',
      phone: m.phone || '',
      email: m.email || '',
      gender: translateGender(m.gender),
      status: translateStatus(m.status),
      joinDate: m.joinDate || '',
      branchName: branchMap.get(m.branchId!) || '',
    };
  }

  const filename = `會員列表_${localToday()}`;

  if (format === 'xlsx' || format === 'excel') {
    const exportResult = await generateExcel(membersColumns, exportData, '會員列表');
    if (!exportResult.success || !exportResult.buffer) {
      return c.json({ success: false, error: exportResult.error || '匯出失敗' }, 500);
    }
    await auditExport(exportData.length);
    return new Response(exportResult.buffer, {
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="${encodeURIComponent(filename)}.xlsx"`,
      },
    });
  }

  const csvResult = generateCsv(membersColumns, exportData);
  if (!csvResult.success || !csvResult.buffer) {
    return c.json({ success: false, error: csvResult.error || '匯出失敗' }, 500);
  }
  await auditExport(exportData.length);
  return new Response(csvResult.buffer, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${encodeURIComponent(filename)}.csv"`,
    },
  });
});

app.get('/:id', async (c) => {
  const id = c.req.param('id');

  const branchIds = await getStaffBranchIds(c);
  const [[member], memberContracts] = await Promise.all([
    db
      .select(MEMBER_RETURNING)
      .from(members)
      .where(and(eq(members.id, id), eq(members.tenantId, c.get('tenantId')!)))
      .limit(1),
    db
      .select(MEMBER_CONTRACT_SELECT)
      .from(contracts)
      .where(and(eq(contracts.memberId, id), inArray(contracts.branchId, branchIds)))
      .orderBy(desc(contracts.createdAt)),
  ]);

  if (!member || !branchIds.includes(member.branchId!)) {
    return c.json({ success: false, error: '會員不存在' }, 404);
  }

  return c.json({
    success: true,
    data: {
      ...memberResponse(member, c.get('user')?.role),
      contracts: memberContracts,
    },
  });
});

app.post('/', zValidator('json', createMemberSchema), async (c) => {
  const tenantId = c.get('tenantId')!;
  const data = c.req.valid('json');
  if (data.status !== undefined && !['super_admin', 'admin', 'manager'].includes(c.get('user')!.role)) {
    return c.json({ success: false, error: '權限不足' }, 403);
  }
  if (data.status === 'ACTIVE') return c.json({ success: false, error: MANUAL_ACTIVATION_ERROR }, 400);

  const branchIds = await getStaffBranchIds(c);
  if (!branchIds.includes(data.branchId)) {
    return invalidStaffBranch(c);
  }
  if (data.salesPersonId && !await validSalesPerson(data.salesPersonId, tenantId, branchIds)) {
    return c.json(INVALID_SALES_PERSON, 400);
  }

  const id = randomUUID();
  if (data.idNumber) data.idNumber = encryptField('members.id_number:' + id, data.idNumber);
  try {
    const [newMember] = await db.transaction(async tx => {
      if (data.phone) await claimMemberPhone(tx, tenantId, data.phone);
      return tx.insert(members).values({
        ...data, id, status: data.status ?? NEW_MEMBER_STATUS, phone: data.phone ?? '', memberCode: await nextMemberCode(tx), joinDate: data.joinDate || localToday(), tenantId,
      }).returning(MEMBER_RETURNING);
    });
    return c.json({ success: true, data: memberResponse(newMember!, c.get('user')?.role) }, 201);
  } catch (error) {
    if (isPhoneTakenError(error)) return c.json({ success: false, error: '此電話已由其他會員使用' }, 409);
    throw error;
  }
});

app.patch('/:id', zValidator('param', memberParams), zValidator('json', updateMemberSchema), async (c) => {
  const { id } = c.req.valid('param');
  const tenantId = c.get('tenantId')!;
  const data = c.req.valid('json');
  if (data.idNumber) data.idNumber = encryptField('members.id_number:' + id, data.idNumber);

  const branchIds = await getStaffBranchIds(c);
  if (branchIds.length === 0) {
    return c.json({ success: false, error: '無權限修改此會員' }, 403);
  }

  if (data.branchId && !branchIds.includes(data.branchId)) {
    return invalidStaffBranch(c);
  }

  const branchCondition = branchIds.length === 1 ? eq(members.branchId, branchIds[0]) : inArray(members.branchId, branchIds);
  // Only a new value is checked, so a member whose salesperson has left can still be saved.
  if (data.salesPersonId) {
    const [current] = await db.select({ salesPersonId: members.salesPersonId }).from(members)
      .where(and(eq(members.id, id), eq(members.tenantId, tenantId), branchCondition)).limit(1);
    if (current && current.salesPersonId !== data.salesPersonId && !await validSalesPerson(data.salesPersonId, tenantId, branchIds)) {
      return c.json(INVALID_SALES_PERSON, 400);
    }
  }

  const [updatedMember] = await db.transaction(async tx => {
    if (data.phone !== undefined || data.status !== undefined || data.email !== undefined) {
      if (data.status !== undefined) {
        await lockMemberBookings(tx, id);
        // Lifting a restriction can also resolve to EXPIRED without an active contract.
        if (!restrictedStatus(data.status)) await lockGroupBookingSessions(tx, { tenantId, memberId: id });
      }
      // Credentials before member, the lock order reset-password uses.
      if (data.email !== undefined) {
        await tx.select({ id: memberCredentials.id }).from(memberCredentials).where(eq(memberCredentials.memberId, id)).for('update');
      }
      const [own] = await tx.select({ status: members.status, email: members.email }).from(members)
        .where(and(eq(members.id, id), eq(members.tenantId, tenantId), branchCondition)).limit(1).for('update');
      if (!own) return [];
      if (data.status !== undefined) {
        if (!['super_admin', 'admin', 'manager'].includes(c.get('user')!.role)) return ['forbidden'] as const;
        const lifting = restrictedStatus(own.status) && !restrictedStatus(data.status);
        if (lifting || data.status === 'ACTIVE') {
          const [active] = await tx.select({ id: contracts.id }).from(contracts)
            .where(and(eq(contracts.memberId, id), eq(contracts.status, 'ACTIVE'))).limit(1);
          if (lifting) data.status = active ? 'ACTIVE' : 'EXPIRED';
          else if (!active) return ['activation'] as const;
        }
      }
      if (data.phone) await claimMemberPhone(tx, tenantId, data.phone, id);
      // A reset link sent to the old address dies with it.
      if (data.email !== undefined && data.email !== own.email) {
        await tx.update(memberCredentials).set({ passwordResetTokenHash: null, passwordResetExpiresAt: null })
          .where(and(eq(memberCredentials.memberId, id), isNotNull(memberCredentials.passwordResetTokenHash)));
      }
    }
    const updated = await tx.update(members).set({ ...data, phone: data.phone === null ? '' : data.phone, updatedAt: new Date() })
      .where(and(eq(members.id, id), eq(members.tenantId, tenantId), branchCondition))
      .returning(MEMBER_RETURNING);
    if (updated.length && data.status === 'EXPIRED') await cancelFutureGroupBookings(tx, { tenantId, memberId: id });
    return updated;
  }).catch((error: unknown) => {
    if (isPhoneTakenError(error)) return [false] as const;
    throw error;
  });

  if (updatedMember === 'forbidden') return c.json({ success: false, error: '權限不足' }, 403);
  if (updatedMember === 'activation') return c.json({ success: false, error: MANUAL_ACTIVATION_ERROR }, 400);
  if (updatedMember === false) return c.json({ success: false, error: '此電話已由其他會員使用' }, 409);

  if (!updatedMember) {
    return c.json({ success: false, error: '會員不存在' }, 404);
  }

  if (data.status !== undefined) await invalidateAuthChecks();
  return c.json({ success: true, data: memberResponse(updatedMember, c.get('user')?.role) });
});

// Suspends the member; front-desk and coach roles may not
app.delete('/:id', requireRole('super_admin', 'admin', 'manager'), async (c) => {
  const id = c.req.param('id');

  const branchIds = await getStaffBranchIds(c);
  if (branchIds.length === 0) {
    return c.json({ success: false, error: '無權限刪除此會員' }, 403);
  }

  const branchCondition = branchIds.length === 1 ? eq(members.branchId, branchIds[0]) : inArray(members.branchId, branchIds);
  const [updatedMember] = await db.transaction(async tx => tx
    .update(members)
    .set({ status: 'SUSPENDED', updatedAt: new Date() })
    .where(and(eq(members.id, id), branchCondition))
    .returning(MEMBER_ID_SELECT));

  if (!updatedMember) {
    return c.json({ success: false, error: '會員不存在' }, 404);
  }

  await invalidateAuthChecks();
  return c.json({ success: true, message: '會員已封存' });
});

// Get member's contracts
app.get('/:id/contracts', async (c) => {
  const id = c.req.param('id');

  const branchIds = await getStaffBranchIds(c);
  const [[member], result] = await Promise.all([
    db
      .select(MEMBER_BRANCH_SELECT)
      .from(members)
      .where(eq(members.id, id))
      .limit(1),
    db
      .select(MEMBER_CONTRACT_WITH_PLAN_SELECT)
      .from(contracts)
      .leftJoin(membershipPlans, eq(contracts.planId, membershipPlans.id))
      .where(and(eq(contracts.memberId, id), inArray(contracts.branchId, branchIds)))
      .orderBy(desc(contracts.createdAt)),
  ]);

  if (!member || !branchIds.includes(member.branchId!)) {
    return c.json({ success: false, error: '會員不存在' }, 404);
  }

  return c.json({
    success: true,
    data: result.map(r => ({
      ...r.contract,
      plan: r.plan,
    })),
  });
});

// -----------------------------------------------------------------------------
// Coach assignments: /api/members/:id/coaches
// -----------------------------------------------------------------------------

const coachAssignmentSchema = z.object({
  coachId: z.string().uuid(),
  role: z.enum(['PRIMARY', 'SECONDARY']),
});

const COACH_ASSIGNMENT_SELECT = {
  id: coachMemberAssignments.id,
  coachId: coachMemberAssignments.coachId,
  role: coachMemberAssignments.role,
  assignedAt: coachMemberAssignments.assignedAt,
};

/** Condition for the member `id` inside the caller's tenant and branch scope; null when the caller has no branch */
async function scopedMemberCondition(c: Parameters<typeof getStaffBranchIds>[0], id: string) {
  const branchIds = await getStaffBranchIds(c);
  if (branchIds.length === 0) return null;
  return and(eq(members.id, id), eq(members.tenantId, c.get('tenantId')!), inArray(members.branchId, branchIds));
}

async function memberInScope(c: Parameters<typeof getStaffBranchIds>[0], id: string) {
  const condition = await scopedMemberCondition(c, id);
  if (!condition) return false;
  const [member] = await db.select(MEMBER_ID_SELECT).from(members).where(condition).limit(1);
  return Boolean(member);
}

const memberBranchInput = z.object({ branchIds: z.array(z.uuid().toLowerCase()).max(100) });

async function memberBranchData(exec: typeof db | DbTransaction, tenantId: string, memberId: string, mainId: string) {
  const [mainBranch] = await exec.select({ id: branches.id, name: branches.name }).from(branches)
    .where(and(eq(branches.id, mainId), eq(branches.tenantId, tenantId)));
  if (!mainBranch) return null;
  const others = await exec.select({ branchId: branches.id, name: branches.name }).from(memberBranches)
    .innerJoin(branches, eq(branches.id, memberBranches.otherBranchId))
    .where(and(eq(memberBranches.memberId, memberId), eq(memberBranches.tenantId, tenantId),
      eq(branches.tenantId, tenantId), ne(branches.id, mainId)))
    .orderBy(branches.name, branches.id);
  return { mainBranch, branches: others };
}

app.get('/:id/branches', zValidator('param', memberParams), async (c) => {
  const { id } = c.req.valid('param');
  const condition = await scopedMemberCondition(c, id);
  const [member] = condition ? await db.select({ branchId: members.branchId }).from(members).where(condition) : [];
  const data = member && await memberBranchData(db, c.get('tenantId')!, id, member.branchId);
  if (!data) return c.json({ success: false, error: '會員不存在' }, 404);
  return c.json({ success: true, data });
});

app.put('/:id/branches', requireRole('admin'), zValidator('param', memberParams),
  zValidator('json', memberBranchInput), async (c) => {
    const tenantId = c.get('tenantId')!;
    const { id } = c.req.valid('param');
    const { branchIds: wanted } = c.req.valid('json');
    return db.transaction(async tx => {
      const [member] = await tx.select({ branchId: members.branchId }).from(members)
        .where(and(eq(members.id, id), eq(members.tenantId, tenantId))).for('update');
      if (!member) return c.json({ success: false, error: '會員不存在' }, 404);
      const current = await memberBranchData(tx, tenantId, id, member.branchId);
      if (!current) return c.json({ success: false, error: '會員不存在' }, 404);
      const existing = current.branches.map(b => b.branchId);
      const error = await otherBranchError(tx, { tenantId, mainBranchId: member.branchId, wanted, existing });
      if (error) return c.json({ success: false, error }, 400);

      const removed = existing.filter(branchId => !wanted.includes(branchId));
      const added = wanted.filter(branchId => !existing.includes(branchId));
      if (removed.length) {
        await tx.delete(memberBranches).where(and(eq(memberBranches.tenantId, tenantId),
          eq(memberBranches.memberId, id), inArray(memberBranches.otherBranchId, removed)));
      }
      if (added.length) {
        await tx.insert(memberBranches).values(added.map(otherBranchId => ({ tenantId, memberId: id, otherBranchId })));
      }
      const data = added.length || removed.length ? await memberBranchData(tx, tenantId, id, member.branchId) : current;
      return c.json({ success: true, data });
    });
  });

app.get('/:id/instructors', zValidator('param', memberParams), async c => {
  const { id } = c.req.valid('param');
  if (!await memberInScope(c, id)) return c.json({ success: false, error: '會員不存在' }, 404);
  const tenantId = c.get('tenantId')!;
  const ids = await memberBranchIds(db, tenantId, id);
  return c.json({ success: true, data: await instructorsAt(db, tenantId, ids) });
});

app.get('/:id/coaches', async (c) => {
  const id = c.req.param('id');
  if (!(await memberInScope(c, id))) return c.json({ success: false, error: '會員不存在' }, 404);

  const data = await db.select({ ...COACH_ASSIGNMENT_SELECT, coachName: employees.fullName })
    .from(coachMemberAssignments)
    .innerJoin(employees, eq(employees.id, coachMemberAssignments.coachId))
    .where(and(eq(coachMemberAssignments.memberId, id), isNull(coachMemberAssignments.unassignedAt)))
    .orderBy(asc(coachMemberAssignments.assignedAt));
  return c.json({ success: true, data });
});

app.post('/:id/coaches', zValidator('json', coachAssignmentSchema), async (c) => {
  const id = c.req.param('id');
  const tenantId = c.get('tenantId')!;
  const { coachId, role } = c.req.valid('json');
  const condition = await scopedMemberCondition(c, id);
  if (!condition) return c.json({ success: false, error: '會員不存在' }, 404);

  const result = await db.transaction(async tx => {
    // Locking the member serialises concurrent assignments, so two primaries cannot slip in together.
    const [member] = await tx.select(MEMBER_ID_SELECT).from(members).where(condition).limit(1).for('update');
    if (!member) return { status: 404, error: '會員不存在' } as const;

    const [coach] = await tx.select({ title: jobTitles.code }).from(employees)
      .innerJoin(jobTitles, and(eq(jobTitles.id, employees.jobTitleId), eq(jobTitles.tenantId, tenantId)))
      .where(and(eq(employees.id, coachId), eq(employees.tenantId, tenantId), eq(employees.status, 'ACTIVE'))).limit(1);
    if (!coach || !isCoachJobTitle(coach.title)) return { status: 400, error: '無效的教練' } as const;

    const active = await tx.select({ coachId: coachMemberAssignments.coachId, role: coachMemberAssignments.role })
      .from(coachMemberAssignments)
      .where(and(eq(coachMemberAssignments.memberId, id), isNull(coachMemberAssignments.unassignedAt)));
    if (active.some(a => a.coachId === coachId)) return { status: 409, error: '此教練已指派給這位會員' } as const;
    if (role === 'PRIMARY' && active.some(a => a.role === 'PRIMARY')) return { status: 409, error: '此會員已有主要教練' } as const;

    // (coachId, memberId) is unique whatever unassignedAt is: reassigning reuses the old row.
    const [assignment] = await tx.insert(coachMemberAssignments)
      .values({ coachId, memberId: id, role, tenantId })
      .onConflictDoUpdate({
        target: [coachMemberAssignments.coachId, coachMemberAssignments.memberId],
        set: { role, tenantId, assignedAt: new Date(), unassignedAt: null },
      })
      .returning(COACH_ASSIGNMENT_SELECT);
    return { status: 201, assignment } as const;
  });

  if (result.status !== 201) return c.json({ success: false, error: result.error }, result.status);
  return c.json({ success: true, data: result.assignment }, 201);
});

app.delete('/:id/coaches/:assignmentId', async (c) => {
  const id = c.req.param('id');
  if (!(await memberInScope(c, id))) return c.json({ success: false, error: '會員不存在' }, 404);

  const [assignment] = await db.transaction(tx => tx.update(coachMemberAssignments)
    .set({ unassignedAt: new Date() })
    .where(and(
      eq(coachMemberAssignments.id, c.req.param('assignmentId')),
      eq(coachMemberAssignments.memberId, id),
      isNull(coachMemberAssignments.unassignedAt),
    ))
    .returning(COACH_ASSIGNMENT_SELECT));
  if (!assignment) return c.json({ success: false, error: '找不到此指派' }, 404);
  return c.json({ success: true, data: assignment });
});

export default app;
