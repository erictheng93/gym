import { sql, type SQLWrapper } from 'drizzle-orm';

// Assigned shifts override the branch default. An unscheduled day has no late or early minutes.
export function attendanceTiming(employee: SQLWrapper, branch: SQLWrapper, day: SQLWrapper, checkIn: SQLWrapper, checkOut: SQLWrapper) {
  return sql`
    SELECT
      greatest(0, floor(extract(epoch FROM ((${checkIn} AT TIME ZONE 'Asia/Taipei') -
        (shift.work_day + shift.start_time))) / 60)::int - coalesce(shift.grace_period_minutes, 0)) AS late,
      greatest(0, floor(extract(epoch FROM ((shift.work_day + shift.end_time +
        CASE WHEN shift.end_time <= shift.start_time THEN interval '1 day' ELSE interval '0' END) -
        (${checkOut} AT TIME ZONE 'Asia/Taipei'))) / 60)::int - coalesce(shift.early_leave_minutes, 0)) AS early,
      CASE WHEN ${checkIn} IS NULL OR shift.overtime_start IS NULL THEN 0 ELSE round(greatest(0, extract(epoch FROM ((${checkOut} AT TIME ZONE 'Asia/Taipei') -
        greatest((${checkIn} AT TIME ZONE 'Asia/Taipei'), shift.work_day + shift.overtime_start +
          CASE WHEN shift.overtime_start < shift.start_time THEN interval '1 day' ELSE interval '0' END))) / 3600), 2) END AS overtime
    FROM (
      SELECT d.work_day, s.start_time, s.end_time, s.grace_period_minutes, s.early_leave_minutes, s.overtime_start_after AS overtime_start
      FROM (VALUES (${day}), (${day} - 1)) AS d(work_day)
      CROSS JOIN shift_schedules s
      LEFT JOIN employee_shifts assignment ON assignment.shift_schedule_id=s.id AND assignment.employee_id=${employee}
        AND assignment.effective_date<=d.work_day AND (assignment.end_date IS NULL OR assignment.end_date>=d.work_day)
      WHERE s.branch_id=${branch} AND s.status='published' AND (assignment.id IS NOT NULL OR s.is_default)
        AND (d.work_day=${day} OR (s.end_time<=s.start_time AND
          (${checkIn} AT TIME ZONE 'Asia/Taipei')::time < s.end_time))
        AND (s.applicable_days IS NULL OR s.applicable_days ? (ARRAY[
          'MONDAY','TUESDAY','WEDNESDAY','THURSDAY','FRIDAY','SATURDAY','SUNDAY'
        ])[extract(isodow FROM d.work_day)::int])
      ORDER BY (assignment.id IS NOT NULL) DESC, d.work_day, assignment.effective_date DESC NULLS LAST, assignment.created_at DESC NULLS LAST, s.id
      LIMIT 1
    ) shift
  `;
}
