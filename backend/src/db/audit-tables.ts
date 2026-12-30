type TablePolicy = {
  redact: string[];
  ignore: string[];
  scope?: [fkColumn: string, parentTable: string][];
  tenantLevel?: boolean;
};
const standard: TablePolicy = { redact: [], ignore: ['updated_at'] };
const tenantLevel = { ...standard, tenantLevel: true };
const viaMember: TablePolicy = { ...standard, scope: [['member_id', 'members']] };
const viaEmployee: TablePolicy = { ...standard, scope: [['employee_id', 'employees']] };
const viaSession: TablePolicy = { ...standard, scope: [['session_id', 'class_sessions']] };

export const AUDITED_TABLES: Record<string, TablePolicy> = {
  users: { ...viaEmployee, redact: ['password_hash'], ignore: ['updated_at', 'last_login_at', 'failed_attempts', 'locked_until'] },
  tenants: standard,
  branches: standard,
  job_titles: tenantLevel,
  employees: standard,
  employee_branches: viaEmployee,
  membership_plans: tenantLevel,
  members: { ...standard, redact: ['id_number'] },
  member_branches: viaMember,
  contract_templates: tenantLevel,
  contracts: standard,
  legacy_contract_documents: { ...viaMember, redact: ['content', 'signature', 'title'] },
  contract_logs: { ...standard, scope: [['contract_id', 'contracts']] },
  contract_receivables: { ...standard, scope: [['contract_id', 'contracts']] },
  payments: standard,
  ledger_entries: standard,
  attendances: viaEmployee,
  leave_requests: viaEmployee,
  leave_balances: viaEmployee,
  makeup_requests: standard,
  leave_approval_logs: { ...standard, scope: [['leave_request_id', 'leave_requests'], ['employee_id', 'employees']] },
  makeup_approval_logs: { ...standard, scope: [['makeup_request_id', 'makeup_requests']] },
  classes: standard,
  class_schedules: standard,
  class_sessions: standard,
  bookings: viaSession,
  check_ins: standard,
  leads: standard,
  campaigns: tenantLevel,
  coupons: tenantLevel,
  coupon_usages: viaMember,
  subscriptions: standard,
  invoices: standard,
  files: { ...standard, redact: ['local_content'] },
  lead_activities: { ...standard, scope: [['lead_id', 'leads']] },
  member_credentials: { ...viaMember, redact: ['password_hash', 'password_reset_token_hash', 'password_reset_expires_at', 'last_password_change_at'] },
  member_social_accounts: viaMember,
  class_reviews: viaSession,
  workout_logs: viaMember,
  member_goals: viaMember,
  body_measurements: viaMember,
  issue_reports: standard,
  issue_status_logs: { ...standard, scope: [['issue_id', 'issue_reports']] },
  member_weekly_targets: viaMember,
  coach_availability: { ...standard, scope: [['coach_id', 'employees']] },
  coach_time_off: { ...standard, scope: [['coach_id', 'employees']] },
  pt_sessions: standard,
  pt_session_signatures: { ...standard, scope: [['id', 'pt_sessions']], redact: ['signature'] },
  coach_member_assignments: viaMember,
  coach_notes: viaMember,
  lesson_plans: { ...standard, scope: [['coach_id', 'employees']] },
  teaching_materials: tenantLevel,
  // A record belongs to a personal lesson or to a class booking; the trigger skips the hop whose key is empty.
  class_records: { ...standard, scope: [['pt_session_id', 'pt_sessions'], ['booking_id', 'bookings'], ['session_id', 'class_sessions']] },
  branch_notification_config: { ...standard, redact: ['mitake_password'] },
  salary_records: standard,
  promotion_records: viaEmployee,
  performance_reviews: viaEmployee,
  kpi_templates: tenantLevel,
  shift_schedules: tenantLevel,
  employee_shifts: viaEmployee,
  revenue_targets: standard,
};

export const UNAUDITED_TABLES: string[] = [
  'sessions',
  'cron_job_slots',
  'idempotency_requests',
  'notifications',
  'push_subscriptions',
  'otp_tokens',
  'otp_send_logs',
  'usage_records',
  'audit_logs',
  'member_oauth_states',
  'app_spent_refresh_tokens',
  'member_revoked_sessions',
  'sms_logs',
  'login_failures',
  'legacy_records',
];
