import { readSystemSettings } from '../services/system-settings.js';
import { z } from 'zod';
import { contactPhoneSchema } from '../services/member-phone.js';
import { zValidator } from '../utils/member-validator.js';
import { localToday, addDays, periodWindow } from '../utils/report-dates.js';
import { Hono, type Context } from 'hono';
import {
  db,
  employees,
  branches,
  tenants,
  jobTitles,
  coachMemberAssignments,
  classSessions,
} from '../db/index.js';
import { eq, and, sql, gte, lte } from 'drizzle-orm';
import { coachAuthMiddleware, requireCoach } from '../middleware/index.js';
import type { CoachVariables } from '../middleware/index.js';

// =============================================================================
// COACH PROFILE ROUTES
// =============================================================================
// Get current coach profile and stats

const app = new Hono<{ Variables: CoachVariables }>();

const COUNT_SELECT = { count: sql<number>`count(*)` };

const COACH_PROFILE_EMPLOYEE_SELECT = {
  id: employees.id,
  employeeCode: employees.employeeCode,
  fullName: employees.fullName,
  email: employees.email,
  phone: employees.phone,
  branchId: employees.branchId,
  branchName: branches.name,
  jobTitleId: employees.jobTitleId,
  jobTitleName: jobTitles.name,
  jobTitleCode: jobTitles.code,
  status: employees.status,
  settings: tenants.settings,
};

// Apply auth middleware to all routes
app.use('*', coachAuthMiddleware, requireCoach);

// -----------------------------------------------------------------------------
// GET /api/coach/me - Get Current Coach Profile with Stats
// -----------------------------------------------------------------------------

async function getCoachProfile(c: Context<{ Variables: CoachVariables }>) {
  const coach = c.get('coach')!;

  // Date calculations for classes
  const today = localToday();
  const mondayStr = periodWindow('week', today).start;
  const sundayStr = addDays(mondayStr, 6);

  // Fetch full employee info with joined branch/jobTitle and statistics concurrently in a single round trip
  const [
    [employee],
    [studentCountResult],
    [todayClassCountResult],
    [weekClassCountResult],
  ] = await Promise.all([
    db
      .select(COACH_PROFILE_EMPLOYEE_SELECT)
      .from(employees)
      .leftJoin(branches, eq(employees.branchId, branches.id))
      .leftJoin(jobTitles, eq(employees.jobTitleId, jobTitles.id))
      .leftJoin(tenants, eq(tenants.id, branches.tenantId))
      .where(eq(employees.id, coach.id))
      .limit(1),
    db
      .select(COUNT_SELECT)
      .from(coachMemberAssignments)
      .where(
        and(
          eq(coachMemberAssignments.coachId, coach.id),
          sql`${coachMemberAssignments.unassignedAt} IS NULL`
        )
      ),
    db
      .select(COUNT_SELECT)
      .from(classSessions)
      .where(
        and(
          eq(classSessions.instructorId, coach.id),
          eq(classSessions.sessionDate, today),
          eq(classSessions.sessionStatus, 'SCHEDULED')
        )
      ),
    db
      .select(COUNT_SELECT)
      .from(classSessions)
      .where(
        and(
          eq(classSessions.instructorId, coach.id),
          gte(classSessions.sessionDate, mondayStr),
          lte(classSessions.sessionDate, sundayStr)
        )
      ),
  ]);

  if (!employee) {
    return c.json({
      success: false,
      error: '找不到教練資料',
      code: 'NOT_FOUND',
    }, 404);
  }

  const settings = readSystemSettings(employee.settings);
  return c.json({
    success: true,
    data: {
      id: employee.id,
      employee_code: employee.employeeCode,
      full_name: employee.fullName,
      email: employee.email,
      phone: employee.phone,
      branch_id: employee.branchId,
      branch_name: employee.branchName,
      job_title: employee.jobTitleName,
      job_title_code: employee.jobTitleCode,
      status: employee.status,
      group_classes_enabled: settings.bookingSettings.groupClassesEnabled,
      password_min_length: settings.securitySettings.passwordMinLength,
      stats: {
        student_count: Number(studentCountResult?.count || 0),
        today_class_count: Number(todayClassCountResult?.count || 0),
        week_class_count: Number(weekClassCountResult?.count || 0),
      },
    },
  });
}

app.get('/', getCoachProfile);
export const coachProfileAlias = new Hono<{ Variables: CoachVariables }>()
  .get('/', coachAuthMiddleware, requireCoach, getCoachProfile);

app.patch('/', zValidator('json', z.object({ phone: contactPhoneSchema.nullable() })), async (c) => {
  const coach = c.get('coach')!;
  const { phone } = c.req.valid('json');
  const [updated] = await db.transaction(async tx => tx.update(employees).set({ phone, updatedAt: new Date() })
    .where(and(eq(employees.id, coach.id), eq(employees.tenantId, coach.tenantId)))
    .returning({ phone: employees.phone }));
  if (!updated) return c.json({ success: false, error: '找不到教練資料' }, 404);
  return c.json({ success: true, data: updated });
});

export default app;
