import { sql, type SQLWrapper } from 'drizzle-orm';

// Assigned shifts override the branch default. An unscheduled day has no late or early minutes.
export function attendanceTiming(employee: SQLWrapper, branch: SQLWrapper, day: SQLWrapper, checkIn: SQLWrapper, checkOut: SQLWrapper) {
  return sql`
    SELECT
      greatest(0, floor(extract(epoch FROM ((${checkIn} AT TIME ZONE 'Asia/Taipei') -
        (${day} + shift.start_time))) / 60)::int - coalesce(shift.grace_period_minutes, 0)) AS late,
      greatest(0, floor(extract(epoch FROM ((${day} + shift.end_time +
        CASE WHEN shift.end_time <= shift.start_time THEN interval '1 day' ELSE interval '0' END) -
        (${checkOut} AT TIME ZONE 'Asia/Taipei'))) / 60)::int - coalesce(shift.early_leave_minutes, 0)) AS early
    FROM (
      SELECT s.start_time, s.end_time, s.grace_period_minutes, s.early_leave_minutes, s.applicable_days
      FROM shift_schedules s
      LEFT JOIN employee_shifts a ON a.shift_schedule_id=s.id AND a.employee_id=${employee}
        AND a.effective_date<=${day} AND (a.end_date IS NULL OR a.end_date>=${day})
      WHERE s.branch_id=${branch} AND s.status='published' AND (a.id IS NOT NULL OR s.is_default)
      ORDER BY a.effective_date DESC NULLS LAST, a.created_at DESC NULLS LAST, s.id
      LIMIT 1
    ) shift
    WHERE shift.applicable_days IS NULL OR shift.applicable_days ? (ARRAY[
      'MONDAY','TUESDAY','WEDNESDAY','THURSDAY','FRIDAY','SATURDAY','SUNDAY'
    ])[extract(isodow FROM ${day})::int]
  `;
}
