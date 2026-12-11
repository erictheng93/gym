import { and, eq, or, isNull } from 'drizzle-orm';
import type { MiddlewareHandler } from 'hono';
import { db, branches, employees, jobTitles } from '../db/index.js';
import { isCoachJobTitle } from '../services/coach-jwt.js';
import type { AuthVariables } from './auth.js';

const moduleKeys: Record<string, string> = {
  'membership-plans': 'plans', 'check-ins': 'checkin', bookings: 'classes',
  'job-titles': 'employees', performance: 'hr', payroll: 'hr', 'contract-logs': 'contracts',
};
const personal = ['attendances', 'employee_shifts', 'shift_schedules', 'leave_requests', 'makeup_requests', 'leave_approval_logs', 'makeup_approval_logs', 'leave_balances', 'notifications'];
const frontDesk = ['pt-sessions', 'tenant', 'members', 'contracts', 'contract-logs', 'payments', 'employees', 'job-titles', 'branches', 'membership-plans', 'classes', 'bookings', 'check-ins', 'leads', 'issue-reports', 'coupons', 'pdf'];
const scopedModules: Record<string, string[]> = {
  coach: [...personal, 'employees', 'job-titles', 'branches'],
  staff: [...personal, ...frontDesk],
  hr: [...personal, 'employees', 'job-titles', 'branches', 'payroll', 'performance', 'hr'],
  marketing: [...personal, 'members', 'leads', 'campaigns', 'coupons', 'branches'],
  vice_manager: [...personal, 'pt-sessions', 'members', 'contracts', 'contract-logs', 'payments', 'employees', 'branches', 'membership-plans', 'classes', 'bookings', 'check-ins', 'performance', 'leads', 'reports'],
};

export const staffPermissions: MiddlewareHandler<{ Variables: AuthVariables }> = async (c, next) => {
  const user = c.get('user');
  const [, api, resource, id, operation] = c.req.path.split('/');
  if (!user || api !== 'api' || !resource || ['auth', 'coach', 'member', 'public'].includes(resource)
      || (resource === 'payments' && id === 'webhook')) return next();
  const deny = () => c.json({ success: false, error: '權限不足' }, 403);
  if (user.role === 'super_admin') return resource === 'admin' && id === 'tenants' ? next() : deny();
  if (user.role === 'admin') return next();
  const read = ['GET', 'HEAD'].includes(c.req.method);
  if (user.role !== 'manager' && !Object.hasOwn(scopedModules, user.role)) return deny();
  if (resource === 'audit-logs' && user.role !== 'manager') return deny();
  const allowed = scopedModules[user.role];
  const tenantSummary = read && resource === 'tenant' && !id && ['vice_manager', 'staff'].includes(user.role);
  if (allowed && !allowed.includes(resource) && !tenantSummary) return deny();
  if (user.role === 'staff' && resource === 'tenant' && (!read || (id && id !== 'quota') || operation)) return deny();
  if (user.role === 'staff' && resource === 'bookings' && !read && id && operation !== 'cancel') return deny();
  if (user.role === 'marketing' && ((resource === 'members' && (!read || id)) || (resource === 'branches' && !read))) return deny();
  // Unassigning a coach ends an assignment and deletes nothing: it needs the same right as assigning one.
  const unassign = c.req.method === 'DELETE' && resource === 'members' && operation === 'coaches';
  if (user.role === 'vice_manager' && ((c.req.method === 'DELETE' && !unassign) || (operation === 'cancel' && resource !== 'bookings'))) return deny();

  const module = resource === 'pt-sessions' && read ? 'branches' : user.role === 'staff' && resource === 'tenant' ? 'members' : resource === 'pdf' ? (id === 'contracts' ? 'contracts' : 'payments') : moduleKeys[resource] ?? resource;
  const action = read ? 'read' : c.req.method === 'DELETE' && !unassign ? 'delete' : c.req.method === 'POST' && !id ? 'create' : 'update';

  const [employee] = user.employeeId && user.tenantId ? await db
    .select({ custom: employees.customPermissions, defaults: jobTitles.permissionsConfig, title: jobTitles.code, status: employees.status })
    .from(employees).innerJoin(branches, and(eq(branches.id, employees.branchId), eq(branches.tenantId, user.tenantId)))
    .leftJoin(jobTitles, and(eq(jobTitles.id, employees.jobTitleId), eq(jobTitles.tenantId, user.tenantId)))
    .where(and(eq(employees.id, user.employeeId), or(eq(employees.tenantId, user.tenantId), isNull(employees.tenantId)))).limit(1) : [];
  if (user.employeeId && employee?.status !== 'ACTIVE') return deny();
  if (resource === 'users') return next();
  const coach = user.role === 'coach' || (user.role === 'staff' && employee?.title && isCoachJobTitle(employee.title));
  if (coach && !scopedModules.coach!.includes(resource)) return deny();
  if ((coach || user.role === 'staff') && ['branches', 'employees', 'job-titles', 'coupons', 'membership-plans', 'classes'].includes(resource) && !read) return deny();
  if (!tenantSummary && !['members', 'contracts', 'payments', 'plans', 'employees', 'branches', 'checkin', 'hr', 'reports', 'classes'].includes(module)) return next();
  // Decision 43: store managers administer plans, classes and job titles whatever their job title's policy says.
  if (user.role === 'manager' && ['membership-plans', 'classes', 'job-titles'].includes(resource)) return next();

  const config = employee?.custom ?? employee?.defaults;
  const policy = config && typeof config === 'object' && !Array.isArray(config)
    ? config as Record<string, Record<string, boolean>> : undefined;
  // Existing custom policies use the classes module for both classes and bookings.
  const rules = resource === 'bookings' ? policy?.bookings ?? policy?.classes : policy?.[module];
  if (tenantSummary && (policy?.classes?.read || (user.role === 'staff' && policy?.members?.read))) return next();
  if (tenantSummary) return deny();
  const configured = rules?.[action];
  const issuingContract = c.req.method === 'POST' && resource === 'contracts'
    && (operation === 'signature' || operation === 'activate') && rules?.create === true;
  // Unlinked accounts can read an empty branch directory during onboarding.
  const directory = !user.employeeId && read && ['branches', 'employees', 'job-titles'].includes(resource);
  if (configured !== true && !issuingContract && !directory) return deny();
  return next();
};
