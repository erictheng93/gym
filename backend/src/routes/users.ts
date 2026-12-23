import { recordAuditEvent } from '../services/audit-context.js';
import { lastManagerError, lockTenantAccounts, outranksActor } from '../services/account-protection.js';
import { emailService } from '../services/email.js';
import { newPasswordSchema, passwordLengthError } from '../services/login-policy.js';
import { invalidateAuthChecks } from '../services/auth-cache.js';
import { Hono, type Context } from 'hono';
import { zValidator } from '../utils/member-validator.js';
import { z } from 'zod';
import { hash } from '@node-rs/argon2';
import { db, users, employees, branches, jobTitles, USER_ROLE, STAFF_ROLES } from '../db/index.js';
import { eq, and, desc, sql, like, count, inArray, ne, notExists } from 'drizzle-orm';
import { requireAuth, requireTenant } from '../middleware/index.js';
import type { AuthVariables, TenantVariables } from '../middleware/index.js';
import { getStaffBranchIds } from '../middleware/staff-scope.js';
import type { DbTransaction } from '../services/contract-payment.js';
import { invalidateUserSessions } from '../auth/staff-session.js';

type UserEnv = { Variables: AuthVariables & TenantVariables & { managedBranchId?: string } };
const app = new Hono<UserEnv>();

const USER_SAFE_SELECT = {
  id: users.id,
  email: users.email,
  role: users.role,
  isActive: users.isActive,
  emailVerified: users.emailVerified,
  lastLoginAt: users.lastLoginAt,
  createdAt: users.createdAt,
  updatedAt: users.updatedAt,
  employeeId: users.employeeId,
  tenantId: users.tenantId,
};

const USER_RETURNING = USER_SAFE_SELECT;

const COUNT_SELECT = {
  count: sql<number>`count(*)`,
};

const AVAILABLE_EMPLOYEE_SELECT = {
  id: employees.id,
  fullName: employees.fullName,
  employeeCode: employees.employeeCode,
  email: employees.email,
};

const USER_LIST_JOIN_SELECT = {
  user: USER_SAFE_SELECT,
  employee: {
    id: employees.id,
    fullName: employees.fullName,
    employeeCode: employees.employeeCode,
  },
};

const USER_DETAIL_JOIN_SELECT = {
  user: USER_SAFE_SELECT,
  employee: {
    id: employees.id,
    fullName: employees.fullName,
    employeeCode: employees.employeeCode,
    phone: employees.phone,
    branchId: employees.branchId,
    jobTitleId: employees.jobTitleId,
  },
  branch: {
    id: branches.id,
    name: branches.name,
  },
  jobTitle: {
    id: jobTitles.id,
    name: jobTitles.name,
  },
};

const USER_ID_SELECT = {
  id: users.id,
};

const EMPLOYEE_ID_SELECT = {
  id: employees.id,
};

const EMPLOYEE_USER_SELECT = {
  id: employees.id,
  userId: employees.userId,
};

const USER_EXISTING_SELECT = {
  email: users.email,
  role: users.role,
  isActive: users.isActive,
  id: users.id,
  employeeId: users.employeeId,
};

// The database checks the tenant-scoped email index for both creates and updates,
// including two administrators saving the same address concurrently.
app.onError((error, c) => {
  const cause = (error.cause ?? error) as { code?: string; constraint_name?: string };
  if (cause.code === '23505' && cause.constraint_name === 'users_tenant_email') {
    return c.json({ success: false, error: '此電子郵件已被使用' }, 400);
  }
  throw error;
});

app.use('*', requireAuth);
app.use('*', requireTenant);

app.use('*', async (c, next) => {
  const role = c.get('user')?.role;
  if (role === 'admin') return next();
  if (role !== 'manager') return c.json({ success: false, error: '需要管理員權限' }, 403);
  const [branchId] = await getStaffBranchIds(c);
  if (!branchId) return c.json({ success: false, error: '無法存取此分店' }, 403);
  c.set('managedBranchId', branchId);
  return next();
});

const OUTRANKED = '不可管理職稱權限高於自己的帳號';

export type AccountScope = { tenantId: string; managedBranchId?: string };
type Actor = NonNullable<AuthVariables['user']>;

const scopeOf = (c: Context<UserEnv>): AccountScope => ({ tenantId: c.get('tenantId')!, managedBranchId: c.get('managedBranchId') });

function employeeScope({ tenantId, managedBranchId }: AccountScope) {
  return and(eq(employees.tenantId, tenantId), managedBranchId ? eq(employees.branchId, managedBranchId) : undefined);
}

export function tenantStaff(scope: AccountScope) {
  const tenant = eq(users.tenantId, scope.tenantId);
  if (!scope.managedBranchId) return and(tenant, inArray(users.role, [...STAFF_ROLES]));
  const localEmployees = db.select(EMPLOYEE_ID_SELECT).from(employees).where(employeeScope(scope));
  return and(tenant, inArray(users.role, [...STAFF_ROLES]), ne(users.role, 'admin'), inArray(users.employeeId, localEmployees));
}

/** Why this actor may not create an account with this role and employee link. */
export async function newAccountError(tx: DbTransaction, scope: AccountScope, actor: Actor,
  data: { role: string; employeeId?: string | null }) {
  if (scope.managedBranchId && (data.role === 'admin' || !data.employeeId)) {
    return { error: '只能管理本店員工帳號', status: 403 as const };
  }
  if (!data.employeeId) return undefined;
  const [employee] = await tx.select(EMPLOYEE_USER_SELECT).from(employees)
    .where(and(eq(employees.id, data.employeeId), employeeScope(scope))).for('update');
  if (!employee) return { error: '員工不存在', status: 400 as const };
  if (await outranksActor(tx, actor, scope.tenantId, { employeeId: data.employeeId })) {
    return { error: '不可指派權限高於自己的職稱', status: 403 as const };
  }
  const [linked] = await tx.select(USER_ID_SELECT).from(users).where(eq(users.employeeId, data.employeeId)).limit(1);
  if (employee.userId || linked) return { error: '此員工已有帳號', status: 400 as const };
  return undefined;
}

const createUserSchema = z.object({
  email: z.string().email('請輸入有效的電子郵件'),
  password: newPasswordSchema,
  role: z.enum(STAFF_ROLES),
  employeeId: z.string().uuid().optional().nullable(),
});

const updateUserSchema = z.object({
  email: z.string().email('請輸入有效的電子郵件').optional(),
  role: z.enum(STAFF_ROLES).optional(),
  isActive: z.boolean().optional(),
  employeeId: z.string().uuid().optional().nullable(),
});

const changePasswordSchema = z.object({
  newPassword: newPasswordSchema,
});

export async function updateAccount(tx: DbTransaction, scope: AccountScope, currentUser: Actor, id: string,
  data: z.infer<typeof updateUserSchema>) {
  const { tenantId } = scope;
  if (scope.managedBranchId && (data.role === 'admin' || data.employeeId === null)) {
    return { error: '只能管理本店員工帳號', status: 403 as const };
  }
  let previousEmail: string | undefined;
  await lockTenantAccounts(tx, tenantId);
  const [existingUser] = await tx
    .select(USER_EXISTING_SELECT)
    .from(users)
    .where(and(eq(users.id, id), tenantStaff(scope)))
    .limit(1).for('update');

  if (!existingUser) {
    return { error: '使用者不存在', status: 404 as const };
  }

  if (existingUser.id === currentUser.id) {
    if (data.isActive === false) return { error: '無法停用自己的帳號', status: 400 as const };
    if (data.role && data.role !== existingUser.role) return { error: '無法降級自己的帳號', status: 400 as const };
  }
  const error = await lastManagerError(tx, tenantId, existingUser, data);
  if (error) return { error, status: 400 as const };

  if (scope.managedBranchId && existingUser.id === currentUser.id &&
      data.employeeId !== undefined && data.employeeId !== existingUser.employeeId) {
    return { error: '不可變更自己帳號連結的員工', status: 403 as const };
  }

  // Authorize the current owner even when the same edit also replaces the employee link.
  if (existingUser.employeeId && await outranksActor(tx, currentUser, tenantId, { employeeId: existingUser.employeeId })) {
    return { error: OUTRANKED, status: 403 as const };
  }

  // Validate and lock a new link before checking its authority.
  if (data.employeeId) {
    const [employee] = await tx
      .select(EMPLOYEE_USER_SELECT)
      .from(employees)
      .where(and(eq(employees.id, data.employeeId), employeeScope(scope)))
      .limit(1).for('update');

    if (!employee) {
      return { error: '員工不存在', status: 400 as const };
    }

    // Check if employee already has another user
    const [linked] = await tx.select(USER_ID_SELECT).from(users)
      .where(and(eq(users.employeeId, employee.id), ne(users.id, existingUser.id))).limit(1);
    if ((employee.userId && employee.userId !== existingUser.id) || linked) {
      return { error: '此員工已有其他帳號', status: 400 as const };
    }
  }
  const resultingEmployeeId = data.employeeId ?? existingUser.employeeId;
  if ((data.role !== undefined || data.employeeId) && resultingEmployeeId &&
      await outranksActor(tx, currentUser, tenantId, { employeeId: resultingEmployeeId })) {
    return { error: '不可指派權限高於自己的職稱', status: 403 as const };
  }

  if (data.employeeId !== undefined) {
    // Unlink old employee if any
    if (existingUser.employeeId && existingUser.employeeId !== data.employeeId) {
      await tx.update(employees).set({
        userId: null,
        updatedAt: new Date(),
      }).where(eq(employees.id, existingUser.employeeId));
    }

    if (data.employeeId) {
      await tx.update(employees).set({
        userId: id,
        updatedAt: new Date(),
      }).where(eq(employees.id, data.employeeId));
    }
  }

  const [updatedUser] = await tx
    .update(users)
    .set({
      ...(data.email && { email: data.email.toLowerCase() }),
      ...(data.role && { role: data.role }),
      ...(data.isActive !== undefined && { isActive: data.isActive }),
      ...(data.employeeId !== undefined && { employeeId: data.employeeId }),
      updatedAt: new Date(),
    })
    .where(and(eq(users.id, id), tenantStaff(scope)))
    .returning(USER_RETURNING);
  if (existingUser.id !== currentUser.id && data.email && data.email.toLowerCase() !== existingUser.email.toLowerCase()) {
    previousEmail = existingUser.email;
  }
  return { user: updatedUser, previousEmail };
}

export async function deleteAccount(tx: DbTransaction, scope: AccountScope, currentUser: Actor, id: string) {
  const { tenantId } = scope;
  await lockTenantAccounts(tx, tenantId);
  const target = and(eq(users.id, id), tenantStaff(scope));
  const [existingUser] = await tx.select(USER_EXISTING_SELECT).from(users).where(target).for('update');
  if (!existingUser) return { error: '使用者不存在', status: 404 as const };
  if (existingUser.id === currentUser.id) return { error: '無法刪除自己的帳號', status: 400 as const };
  if (existingUser.employeeId && await outranksActor(tx, currentUser, tenantId, { employeeId: existingUser.employeeId })) {
    return { error: OUTRANKED, status: 403 as const };
  }
  const error = await lastManagerError(tx, tenantId, existingUser, { isActive: false });
  if (error) return { error, status: 400 as const };
  await tx.update(employees).set({ userId: null, updatedAt: new Date() }).where(eq(employees.userId, id));
  await tx.delete(users).where(target); // Sessions cascade on delete.
  return undefined;
}

// Get available employees (not linked to any user) - MUST be before /:id route
app.get('/available-employees', async (c) => {

  const result = await db
    .select(AVAILABLE_EMPLOYEE_SELECT)
    .from(employees)
    .where(and(
      employeeScope(scopeOf(c)),
      eq(employees.status, 'ACTIVE'),
      sql`${employees.userId} IS NULL`,
      notExists(db.select(USER_ID_SELECT).from(users).where(eq(users.employeeId, employees.id)))
    ))
    .orderBy(employees.fullName);

  return c.json({ success: true, data: result });
});

// List users
app.get('/', async (c) => {
  const page = Number(c.req.query('page')) || 1;
  const limit = Math.min(Number(c.req.query('limit')) || 20, 100);
  const offset = (page - 1) * limit;
  const search = c.req.query('search');
  const roleFilter = c.req.query('role');
  const activeFilter = c.req.query('isActive');

  const conditions = [tenantStaff(scopeOf(c))];

  if (search) {
    conditions.push(like(users.email, `%${search}%`));
  }

  if (roleFilter && z.enum(USER_ROLE).safeParse(roleFilter).success) {
    conditions.push(eq(users.role, roleFilter as typeof USER_ROLE[number]));
  }

  if (activeFilter !== undefined) {
    conditions.push(eq(users.isActive, activeFilter === 'true'));
  }

  const [[countResult], result] = await Promise.all([
    db
      .select(COUNT_SELECT)
      .from(users)
      .where(and(...conditions)),
    db
      .select(USER_LIST_JOIN_SELECT)
      .from(users)
      .leftJoin(employees, eq(users.employeeId, employees.id))
      .where(and(...conditions))
      .orderBy(desc(users.createdAt))
      .limit(limit)
      .offset(offset),
  ]);

  const total = Number(countResult?.count || 0);

  return c.json({
    success: true,
    data: result.map(r => ({
      ...r.user,
      employee: r.employee,
    })),
    pagination: {
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    },
  });
});

app.get('/role-counts', async (c) => {
  const rows = await db.select({ role: users.role, total: count() }).from(users)
    .where(tenantStaff(scopeOf(c))).groupBy(users.role);
  return c.json({ success: true, data: Object.fromEntries(rows.map(row => [row.role, row.total])) });
});

// Get user by ID
app.get('/:id', async (c) => {
  const id = c.req.param('id');

  const [result] = await db
    .select(USER_DETAIL_JOIN_SELECT)
    .from(users)
    .leftJoin(employees, eq(users.employeeId, employees.id))
    .leftJoin(branches, eq(employees.branchId, branches.id))
    .leftJoin(jobTitles, eq(employees.jobTitleId, jobTitles.id))
    .where(and(eq(users.id, id), tenantStaff(scopeOf(c))))
    .limit(1);

  if (!result) {
    return c.json({ success: false, error: '使用者不存在' }, 404);
  }

  return c.json({
    success: true,
    data: {
      ...result.user,
      employee: result.employee?.id ? {
        ...result.employee,
        branch: result.branch?.id ? result.branch : null,
        jobTitle: result.jobTitle?.id ? result.jobTitle : null,
      } : null,
    },
  });
});

// Create user
app.post('/', zValidator('json', createUserSchema), async (c) => {
  const tenantId = c.get('tenantId')!;
  const data = c.req.valid('json');

  if (c.get('managedBranchId') && (data.role === 'admin' || !data.employeeId)) {
    return c.json({ success: false, error: '只能管理本店員工帳號' }, 403);
  }
  const passwordError = await passwordLengthError(data.password, tenantId);
  if (passwordError) return c.json({ success: false, error: passwordError }, 400);
  const passwordHash = await hash(data.password, {
    memoryCost: 19456,
    timeCost: 2,
    outputLen: 32,
    parallelism: 1,
  });

  return db.transaction(async tx => {
    const denied = await newAccountError(tx, scopeOf(c), c.get('user')!, data);
    if (denied) return c.json({ success: false, error: denied.error }, denied.status);
    const [newUser] = await tx.insert(users).values({
      email: data.email.toLowerCase(),
      passwordHash,
      role: data.role,
      employeeId: data.employeeId,
      tenantId,
      isActive: true,
      emailVerified: false,
    }).returning(USER_RETURNING);

    // Update employee with userId if linked
    if (data.employeeId) {
      await tx.update(employees).set({
        userId: newUser.id,
        updatedAt: new Date(),
      }).where(eq(employees.id, data.employeeId));
    }

    return c.json({ success: true, data: newUser }, 201);
  });
});

// Update user
app.patch('/:id', zValidator('json', updateUserSchema), async (c) => {
  const id = c.req.param('id');
  const currentUser = c.get('user')!;
  const data = c.req.valid('json');

  const result = await db.transaction(tx => updateAccount(tx, scopeOf(c), currentUser, id, data));
  if (result.error !== undefined) return c.json({ success: false, error: result.error }, result.status);

  if (data.isActive !== undefined || data.employeeId !== undefined || data.role !== undefined) await invalidateAuthChecks();
  // Invalidate sessions if user is deactivated
  if (data.isActive === false) {
    await invalidateUserSessions(id);
  }

  if (result.previousEmail) {
    void emailService.sendAccountChanged(result.previousEmail, 'email_changed').catch(e => console.error('[users] notify failed', e));
  }
  return c.json({ success: true, data: result.user });
});

// Reset user password (admin action)
app.post('/:id/reset-password', zValidator('json', changePasswordSchema), async (c) => {
  const id = c.req.param('id');
  const tenantId = c.get('tenantId')!;
  const { newPassword } = c.req.valid('json');

  const passwordError = await passwordLengthError(newPassword, tenantId);
  if (passwordError) return c.json({ success: false, error: passwordError }, 400);
  const passwordHash = await hash(newPassword, {
    memoryCost: 19456,
    timeCost: 2,
    outputLen: 32,
    parallelism: 1,
  });

  const updated = await db.transaction(async tx => {
    const target = and(eq(users.id, id), tenantStaff(scopeOf(c)));
    const [account] = await tx.select({ employeeId: users.employeeId }).from(users).where(target).for('update');
    if (!account) return c.json({ success: false, error: '使用者不存在' }, 404);
    if (account.employeeId && await outranksActor(tx, c.get('user')!, tenantId, { employeeId: account.employeeId })) {
      return c.json({ success: false, error: '不可指派權限高於自己的職稱' }, 403);
    }
    const [row] = await tx.update(users).set({
      tokenVersion: sql`${users.tokenVersion} + 1`,
      failedAttempts: 0,
      lockedUntil: null,
      passwordHash,
      updatedAt: new Date(),
    }).where(target).returning({ id: users.id, email: users.email });
    if (row) await recordAuditEvent(tx, { action: 'password_reset', resourceType: 'users', resourceId: id, tenantId });
    return row ?? c.json({ success: false, error: '使用者不存在' }, 404);
  });
  if (updated instanceof Response) return updated;
  await invalidateAuthChecks();
  await invalidateUserSessions(id);

  if (updated.id !== c.get('user')!.id) {
    void emailService.sendAccountChanged(updated.email, 'password_reset').catch(e => console.error('[users] notify failed', e));
  }
  return c.json({ success: true, message: '密碼已重設' });
});

// Delete user
app.delete('/:id', async (c) => {
  const id = c.req.param('id');
  const currentUser = c.get('user')!;

  const denied = await db.transaction(tx => deleteAccount(tx, scopeOf(c), currentUser, id));
  if (denied) return c.json({ success: false, error: denied.error }, denied.status);
  await invalidateAuthChecks();
  return c.json({ success: true, message: '使用者已刪除' });
});

export default app;
