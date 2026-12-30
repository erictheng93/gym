import {
  pgTable,
  uuid,
  varchar,
  text,
  boolean,
  integer,
  decimal,
  date,
  time,
  timestamp,
  jsonb,
  inet,
  real,
  index,
  uniqueIndex,
  check,
} from 'drizzle-orm/pg-core';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import { relations, sql } from 'drizzle-orm';
import { normalizedPhoneSql } from '../utils/phone';

// =============================================================================
// ENUMS (as const for type safety)
// =============================================================================

export const STATUS = ['active', 'archived'] as const;
export const BRANCH_TYPE = ['HEADQUARTER', 'BRANCH'] as const;
export const EMPLOYMENT_STATUS = ['ACTIVE', 'RESIGNED', 'LEAVE'] as const;
export const EMPLOYMENT_TYPE = ['FULL_TIME', 'PART_TIME', 'FREELANCE'] as const;
export const MEMBER_STATUS = ['ACTIVE', 'EXPIRED', 'SUSPENDED', 'BANNED', 'INACTIVE'] as const;
export const GENDER = ['MALE', 'FEMALE', 'OTHER'] as const;
export const PLAN_TYPE = ['TIME_BASED', 'COUNT_BASED'] as const;
export const CONTRACT_STATUS = ['DRAFT', 'ACTIVE', 'PAUSED', 'EXPIRED', 'CANCELLED', 'TRANSFERRED'] as const;
export const PAYMENT_STATUS = ['UNPAID', 'PARTIAL', 'PAID', 'REFUNDED'] as const;
export const PAYMENT_METHOD = ['CASH', 'CREDIT_CARD', 'DEBIT_CARD', 'BANK_TRANSFER', 'LINE_PAY', 'OTHER'] as const;
export const PAYMENT_TYPE = ['INCOME', 'REFUND'] as const;
// payments.status: gateway checkout rows start PENDING and become COMPLETED when the
// gateway confirms (webhook) or FAILED when the checkout expires / cannot be created.
// Staff-entered payments and refunds are COMPLETED. Only COMPLETED rows count as paid.
export const PAYMENT_RECORD_STATUS = ['PENDING', 'COMPLETED', 'FAILED', 'VOIDED'] as const;
// Money outside contracts. Contract receipts and refunds live in payments only.
export const LEDGER_DIRECTION = ['INCOME', 'EXPENSE'] as const;
export const LEDGER_STATUS = ['PENDING', 'CONFIRMED', 'VOIDED'] as const;
export const LEDGER_CATEGORY = {
  INCOME: ['SINGLE_ENTRY', 'VENUE_RENTAL', 'OTHER_INCOME'],
  EXPENSE: ['MARKETING', 'SUPPLIES', 'UTILITIES', 'MAINTENANCE', 'OTHER_EXPENSE'],
} as const;
export const LEAVE_TYPE = ['ANNUAL', 'SICK', 'PERSONAL', 'MATERNITY', 'BEREAVEMENT', 'OTHER'] as const;
export const LEAVE_STATUS = ['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED'] as const;
export const LOG_TYPE = ['PAUSE', 'RESUME', 'EXTEND', 'TRANSFER', 'CANCEL', 'REFUND', 'CLASS_USED', 'CLASS_REFUND', 'EXPIRE', 'RENEWAL', 'REVERT'] as const;
export const TENANT_STATUS = ['trial', 'active', 'suspended', 'cancelled'] as const;
export const TENANT_PLAN = ['starter', 'professional', 'enterprise', 'custom'] as const;
export const BILLING_CYCLE = ['monthly', 'yearly'] as const;
export const STAFF_ROLES = ['admin', 'manager', 'vice_manager', 'coach', 'staff', 'marketing', 'hr'] as const;
export const USER_ROLE = ['super_admin', ...STAFF_ROLES] as const;
export const CLASS_CATEGORY = ['YOGA', 'CARDIO', 'STRENGTH', 'DANCE', 'SPINNING', 'PILATES', 'BOXING', 'SWIMMING', 'OTHER'] as const;
export const DIFFICULTY_LEVEL = ['BEGINNER', 'INTERMEDIATE', 'ADVANCED'] as const;
export const SESSION_STATUS = ['SCHEDULED', 'CANCELLED', 'COMPLETED'] as const;
export const BOOKING_STATUS = ['CONFIRMED', 'WAITLIST', 'CANCELLED', 'ATTENDED', 'NO_SHOW'] as const;
export const CHECKIN_METHOD = ['QR_CODE', 'MANUAL', 'CARD', 'BIOMETRIC'] as const;
export const OTP_TYPE = ['phone', 'email'] as const;
export const AUDIT_ACTION = ['create', 'read', 'update', 'delete', 'login', 'logout', 'login_failed', 'permission_denied', 'export', 'import', 'config_change', 'password_change', 'password_reset', 'quota_exceeded', 'attendance_review', 'payment', 'refund'] as const;
export const AUDIT_SEVERITY = ['debug', 'info', 'warning', 'error', 'critical'] as const;

// =============================================================================
// AUTH TABLES
// =============================================================================

export const users = pgTable('users', {
  tokenVersion: integer('token_version').notNull().default(0),
  id: uuid('id').primaryKey().defaultRandom(),
  email: varchar('email', { length: 255 }).notNull(),
  passwordHash: varchar('password_hash', { length: 255 }),
  failedAttempts: integer('failed_attempts').notNull().default(0),
  lockedUntil: timestamp('locked_until', { withTimezone: true }),
  role: varchar('role', { length: 50 }).notNull().$type<typeof USER_ROLE[number]>(),
  employeeId: uuid('employee_id'),
  tenantId: uuid('tenant_id'),
  isActive: boolean('is_active').default(true),
  emailVerified: boolean('email_verified').default(false),
  lastLoginAt: timestamp('last_login_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }),
}, (table) => [
  uniqueIndex('users_tenant_email').on(table.tenantId, table.email),
  uniqueIndex('users_platform_email').on(table.email).where(sql`${table.tenantId} is null`),
  check('users_platform_detached', sql`${table.role} <> 'super_admin' OR (${table.tenantId} IS NULL AND ${table.employeeId} IS NULL)`),
]);

export const sessions = pgTable('sessions', {
  id: varchar('id', { length: 255 }).primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  ipAddress: inet('ip_address'),
  userAgent: text('user_agent'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
});

// =============================================================================
// MULTI-TENANT TABLES
// =============================================================================

export const tenants = pgTable('tenants', {
  id: uuid('id').primaryKey().defaultRandom(),
  status: varchar('status', { length: 20 }).default('active'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }),
  name: varchar('name', { length: 255 }).notNull(),
  slug: varchar('slug', { length: 100 }).unique().notNull(),
  email: varchar('email', { length: 255 }).notNull(),
  phone: varchar('phone', { length: 20 }),
  planType: varchar('plan_type', { length: 50 }).default('starter').$type<typeof TENANT_PLAN[number]>(),
  tenantStatus: varchar('tenant_status', { length: 20 }).default('trial').$type<typeof TENANT_STATUS[number]>(),
  trialEndsAt: timestamp('trial_ends_at', { withTimezone: true }),
  billingCycle: varchar('billing_cycle', { length: 20 }).default('monthly').$type<typeof BILLING_CYCLE[number]>(),
  nextBillingDate: date('next_billing_date'),
  monthlyPrice: decimal('monthly_price', { precision: 10, scale: 2 }),
  settings: jsonb('settings').default({}),
  createdBy: uuid('created_by'),
}, (table) => [
  index('idx_tenants_status').on(table.status),
  index('idx_tenants_tenant_status').on(table.tenantStatus),
  index('idx_tenants_slug').on(table.slug),
  index('idx_tenants_plan_type').on(table.planType),
]);

// =============================================================================
// CORE BUSINESS TABLES
// =============================================================================

export const branches = pgTable('branches', {
  id: uuid('id').primaryKey().defaultRandom(),
  status: varchar('status', { length: 20 }).default('published'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }),
  name: varchar('name', { length: 255 }).notNull(),
  code: varchar('code', { length: 20 }).notNull(),
  type: varchar('type', { length: 20 }).notNull().default('BRANCH').$type<typeof BRANCH_TYPE[number]>(),
  address: text('address'),
  phone: varchar('phone', { length: 50 }),
  taxId: varchar('tax_id', { length: 20 }),
  settings: jsonb('settings').default({}),
  tenantId: uuid('tenant_id').references(() => tenants.id, { onDelete: 'cascade' }),
}, (table) => [
  index('idx_branches_tenant_id').on(table.tenantId),
  index('idx_branches_tenant_status').on(table.tenantId, table.status),
]);

export const jobTitles = pgTable('job_titles', {
  id: uuid('id').primaryKey().defaultRandom(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  name: varchar('name', { length: 100 }).notNull(),
  code: varchar('code', { length: 20 }).notNull(),
  description: text('description'),
  level: integer('level').default(0),
  sort: integer('sort'),
  permissionsConfig: jsonb('permissions_config').notNull().default({}),
  tenantId: uuid('tenant_id').references(() => tenants.id),
}, (table) => [
  index('idx_job_titles_tenant').on(table.tenantId),
]);

export const employees = pgTable('employees', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').references(() => users.id),
  branchId: uuid('branch_id').notNull().references(() => branches.id),
  jobTitleId: uuid('job_title_id').notNull().references(() => jobTitles.id),
  employeeCode: varchar('employee_code', { length: 20 }).notNull(),
  fullName: varchar('full_name', { length: 100 }).notNull(),
  phone: varchar('phone', { length: 50 }),
  email: varchar('email', { length: 255 }),
  status: varchar('status', { length: 20 }).notNull().default('ACTIVE').$type<typeof EMPLOYMENT_STATUS[number]>(),
  employmentType: varchar('employment_type', { length: 20 }).notNull().$type<typeof EMPLOYMENT_TYPE[number]>(),
  hireDate: date('hire_date').notNull(),
  resignDate: date('resign_date'),
  basicSalary: decimal('basic_salary', { precision: 12, scale: 2 }),
  customPermissions: jsonb('custom_permissions'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }),
  tenantId: uuid('tenant_id'),
}, (table) => [
  uniqueIndex('employees_tenant_code').on(table.tenantId, table.employeeCode),
  index('idx_employees_branch').on(table.branchId),
  index('idx_employees_tenant').on(table.tenantId),
]);

export const DEFAULT_DAYS_PER_COUNT = 7;

export const membershipPlans = pgTable('membership_plans', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: varchar('name', { length: 100 }).notNull(),
  code: varchar('code', { length: 20 }).notNull(),
  planType: varchar('type', { length: 20 }).notNull().$type<typeof PLAN_TYPE[number]>(),
  description: text('description'),
  durationMonths: integer('duration_months'),
  classCounts: integer('class_counts'),
  daysPerCount: integer('days_per_count').notNull().default(DEFAULT_DAYS_PER_COUNT),
  groupSize: integer('group_size').notNull().default(1),
  includesGroupClasses: boolean('includes_group_classes').notNull().default(true),
  price: decimal('price', { precision: 12, scale: 2 }).notNull(),
  allowPause: boolean('allow_pause').notNull().default(false),
  maxPauseDays: integer('max_pause_days'),
  allowTransfer: boolean('allow_transfer').notNull().default(false),
  isActive: boolean('is_active').notNull().default(true),
  sort: integer('sort'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }),
  tenantId: uuid('tenant_id').references(() => tenants.id),
  branchId: uuid('branch_id').references(() => branches.id),
}, (table) => [
  check('membership_plans_days_per_count_valid', sql`${table.daysPerCount} BETWEEN 1 AND 365`),
  check('membership_plans_group_size_valid', sql`${table.groupSize} BETWEEN 1 AND 4`),
  check('membership_plans_term_valid', sql`${table.planType} <> 'COUNT_BASED' OR ${table.classCounts}::bigint * ${table.daysPerCount} <= 3650`),
  index('idx_membership_plans_tenant').on(table.tenantId),
  index('idx_membership_plans_branch').on(table.branchId),
]);

export const members = pgTable('members', {
  tokenVersion: integer('token_version').notNull().default(0),
  id: uuid('id').primaryKey().defaultRandom(),
  memberCode: varchar('member_code', { length: 20 }).notNull().unique(),
  fullName: varchar('full_name', { length: 100 }).notNull(),
  phone: varchar('phone', { length: 50 }).notNull(),
  normalizedPhone: text('normalized_phone')
    .generatedAlwaysAs(sql`nullif(${normalizedPhoneSql(sql.identifier('phone'))}, '')`),
  email: varchar('email', { length: 255 }),
  gender: varchar('gender', { length: 10 }).$type<typeof GENDER[number]>(),
  birthday: date('birthday'),
  idNumber: text('id_number'),
  address: text('address'),
  emergencyContact: varchar('emergency_contact', { length: 100 }),
  emergencyPhone: varchar('emergency_phone', { length: 50 }),
  branchId: uuid('branch_id').notNull().references(() => branches.id),
  salesPersonId: uuid('sales_person_id').references(() => employees.id),
  status: varchar('status', { length: 20 }).notNull().default('ACTIVE').$type<typeof MEMBER_STATUS[number]>(),
  joinDate: date('join_date').notNull(),
  tags: jsonb('tags'),
  notificationPreferences: jsonb('notification_preferences'),
  notes: text('notes'),
  avatar: uuid('avatar'),
  height: real('height'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }),
  tenantId: uuid('tenant_id').notNull(),
}, (table) => [
  index('idx_members_fullname_trgm').using('gin', table.fullName.op('gin_trgm_ops')),
  index('idx_members_membercode_trgm').using('gin', table.memberCode.op('gin_trgm_ops')),
  check('members_id_number_encrypted', sql`${table.idNumber} ~ '^v[0-9]+[.][A-Za-z0-9_-]{39,}$'`),
  check('members_phone_valid_tw_mobile', sql`${table.normalizedPhone} !~ '^([+]|00)?8860?9'`),
  uniqueIndex('members_tenant_normalized_phone_uidx').on(table.tenantId, table.normalizedPhone),
  index('idx_members_phone_trgm').using('gin', table.phone.op('gin_trgm_ops')),
  index('idx_members_email_trgm').using('gin', table.email.op('gin_trgm_ops')),
  index('idx_members_branch').on(table.branchId),
  index('idx_members_status').on(table.status),
  index('idx_members_tenant').on(table.tenantId),
]);

// Keep branch_id on the person as the sole source of staff access and audit scope.
export const employeeBranches = pgTable('employee_branches', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  employeeId: uuid('employee_id').notNull().references(() => employees.id, { onDelete: 'cascade' }),
  otherBranchId: uuid('other_branch_id').notNull().references(() => branches.id),
  canTeach: boolean('can_teach').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex('uq_employee_branches').on(table.employeeId, table.otherBranchId),
  index('idx_employee_branches_branch').on(table.otherBranchId),
]);

export const memberBranches = pgTable('member_branches', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  memberId: uuid('member_id').notNull().references(() => members.id, { onDelete: 'cascade' }),
  otherBranchId: uuid('other_branch_id').notNull().references(() => branches.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex('uq_member_branches').on(table.memberId, table.otherBranchId),
]);

export const contractTemplates = pgTable('contract_templates', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  name: varchar('name', { length: 100 }).notNull(),
  planType: varchar('plan_type', { length: 20 }).notNull().$type<typeof PLAN_TYPE[number]>(),
  version: integer('version').notNull(),
  body: text('body').notNull(),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
}, table => [
  uniqueIndex('uq_contract_templates_active').on(table.tenantId, table.planType).where(sql`is_active`),
  uniqueIndex('uq_contract_templates_version').on(table.tenantId, table.planType, table.version),
]);

export const contracts = pgTable('contracts', {
  id: uuid('id').primaryKey().defaultRandom(),
  templateId: uuid('template_id').references(() => contractTemplates.id),
  contractNo: varchar('contract_no', { length: 30 }).notNull().unique(),
  memberId: uuid('member_id').notNull().references(() => members.id),
  planId: uuid('plan_id').notNull().references(() => membershipPlans.id),
  branchId: uuid('branch_id').notNull().references(() => branches.id),
  salesPersonId: uuid('sales_person_id').references(() => employees.id),
  status: varchar('status', { length: 20 }).notNull().default('published').$type<typeof CONTRACT_STATUS[number]>(),
  signDate: date('sign_date'),
  reviewDeliveredOn: date('review_delivered_on'),
  startDate: date('start_date').notNull(),
  originalEndDate: date('original_end_date').notNull(),
  endDate: date('end_date').notNull(),
  soldCounts: integer('sold_counts'),
  remainingCounts: integer('remaining_counts'),
  totalAmount: decimal('total_amount', { precision: 12, scale: 2 }).notNull(),
  paidAmount: decimal('paid_amount', { precision: 12, scale: 2 }).notNull().default('0'),
  paymentStatus: varchar('payment_status', { length: 20 }).notNull().default('UNPAID').$type<typeof PAYMENT_STATUS[number]>(),
  guardianName: varchar('guardian_name', { length: 100 }),
  guardianPhone: varchar('guardian_phone', { length: 50 }),
  guardianSignature: uuid('guardian_signature'), // files.id
  digitalSignature: uuid('digital_signature'), // files.id of the member's signature PNG
  contractPdf: uuid('contract_pdf'),
  // Set on the recipient's contract created by POST /api/contracts/:id/transfer
  transferredFromContractId: uuid('transferred_from_contract_id').references((): AnyPgColumn => contracts.id),
  termsAccepted: boolean('terms_accepted').notNull().default(false),
  notes: text('notes'),
  createdBy: uuid('created_by').references(() => employees.id),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }),
  tenantId: uuid('tenant_id').notNull(),
}, (table) => [
  check('contracts_guardian_complete', sql`num_nonnulls(guardian_name, guardian_phone, guardian_signature) IN (0, 3)`),
  check('contracts_sold_counts_valid', sql`${table.soldCounts} >= 0 AND ${table.remainingCounts} <= ${table.soldCounts}`),
  index('idx_contracts_contractno_trgm').using('gin', table.contractNo.op('gin_trgm_ops')),
  index('idx_contracts_status_end').on(table.status, table.endDate),
  index('idx_contracts_member_status_end').on(table.memberId, table.status, table.endDate),
  index('idx_contracts_member').on(table.memberId),
  index('idx_contracts_branch').on(table.branchId),
  index('idx_contracts_status').on(table.status),
  index('idx_contracts_tenant').on(table.tenantId),
  index('idx_contracts_branch_status').on(table.branchId, table.status),
  index('idx_contracts_end_date').on(table.endDate),
]);

export const legacyContractDocuments = pgTable('legacy_contract_documents', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  memberId: uuid('member_id').notNull().references(() => members.id),
  contractId: uuid('contract_id').references(() => contracts.id),
  coachEmployeeId: uuid('coach_employee_id').references(() => employees.id),
  title: varchar('title', { length: 255 }).notNull(),
  content: text('content').notNull(),
  signature: text('signature').notNull(),
  signedAt: timestamp('signed_at', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
  linkReason: varchar('link_reason', { length: 500 }),
}, table => [
  index('idx_legacy_contracts_member').on(table.memberId, table.signedAt),
  check('legacy_contract_documents_encrypted', sql`${table.content} LIKE 'v1.%' AND ${table.signature} LIKE 'v1.%'`),
  check('legacy_contract_documents_link_reason', sql`${table.contractId} IS NULL OR ${table.linkReason} IS NOT NULL`),
]);

export const contractReceivables = pgTable('contract_receivables', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  contractId: uuid('contract_id').notNull().references(() => contracts.id),
  dueDate: date('due_date').notNull(),
  amount: decimal('amount', { precision: 12, scale: 2 }).notNull(),
  writtenOffAmount: decimal('written_off_amount', { precision: 12, scale: 2 }).notNull().default('0'),
  writtenOffReason: varchar('written_off_reason', { length: 500 }),
  writtenOffAt: timestamp('written_off_at', { withTimezone: true }),
  writtenOffBy: uuid('written_off_by').references(() => employees.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }),
}, (table) => [
  check('contract_receivables_amount_positive', sql`${table.amount} > 0`),
  check('contract_receivables_written_off_valid', sql`${table.writtenOffAmount} BETWEEN 0 AND ${table.amount}`),
  index('idx_contract_receivables_contract_due').on(table.contractId, table.dueDate),
]);

export const contractLogs = pgTable('contract_logs', {
  id: uuid('id').primaryKey().defaultRandom(),
  status: varchar('status', { length: 20 }).default('active'),
  dateCreated: timestamp('date_created', { withTimezone: true }).defaultNow(),
  contractId: uuid('contract_id').notNull().references(() => contracts.id),
  logType: varchar('log_type', { length: 20 }).notNull().$type<typeof LOG_TYPE[number]>(),
  startDate: date('start_date'),
  endDate: date('end_date'),
  daysAffected: integer('days_affected'),
  reason: text('reason'),
  createdByEmployee: uuid('created_by_employee').references(() => employees.id),
  branchId: uuid('branch_id').references(() => branches.id),
  originalMemberId: uuid('original_member_id').references(() => members.id),
  targetMemberId: uuid('target_member_id').references(() => members.id),
  tenantId: uuid('tenant_id').references(() => tenants.id),
}, (table) => [
  index('idx_contract_logs_contract').on(table.contractId),
]);

export const payments = pgTable('payments', {
  id: uuid('id').primaryKey().defaultRandom(),
  contractId: uuid('contract_id').notNull().references(() => contracts.id),
  memberId: uuid('member_id').notNull().references(() => members.id),
  branchId: uuid('branch_id').notNull().references(() => branches.id),
  amount: decimal('amount', { precision: 10, scale: 2 }).notNull(),
  paymentMethod: varchar('payment_method', { length: 20 }).notNull().$type<typeof PAYMENT_METHOD[number]>(),
  commissionEmployeeId: uuid('commission_employee_id'),
  commissionPeriod: varchar('commission_period', { length: 7 }),
  // Completed refunds: who loses commission for the receipts refunded (decision 83), set by capture_commission
  commissionClawback: jsonb('commission_clawback').$type<{ income_id: string; employee_id: string | null; period: string | null; amount: number; income_date: string; returned_period?: string; returned_at?: string }[]>(),
  paymentDate: timestamp('payment_date', { withTimezone: true }).defaultNow().notNull(),
  type: varchar('type', { length: 20 }).notNull().default('INCOME').$type<typeof PAYMENT_TYPE[number]>(),
  status: varchar('status', { length: 20 }).notNull().default('COMPLETED').$type<typeof PAYMENT_RECORD_STATUS[number]>(),
  receiptNo: varchar('receipt_no', { length: 100 }), // gateway transaction id (Stripe cs_… ids are ~66 chars); idempotency marker
  notes: varchar('notes', { length: 255 }),
  createdBy: uuid('created_by').references(() => employees.id),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  tenantId: uuid('tenant_id').notNull(),
}, (table) => [
  check('payments_amount_valid', sql`${table.amount} > 0 OR (${table.type} = 'REFUND' AND ${table.amount} < 0)`),
  index('idx_payments_commission').on(table.commissionEmployeeId, table.commissionPeriod),
  index('idx_payments_contract').on(table.contractId),
  index('idx_payments_branch').on(table.branchId),
  index('idx_payments_member').on(table.memberId),
  index('idx_payments_branch_date').on(table.branchId, table.paymentDate),
  index('idx_payments_date_type').on(table.paymentDate, table.type),
]);

export const ledgerEntries = pgTable('ledger_entries', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  branchId: uuid('branch_id').notNull().references(() => branches.id),
  direction: varchar('direction', { length: 20 }).notNull().$type<typeof LEDGER_DIRECTION[number]>(),
  category: varchar('category', { length: 30 }).notNull().$type<typeof LEDGER_CATEGORY[typeof LEDGER_DIRECTION[number]][number]>(),
  amount: decimal('amount', { precision: 12, scale: 2 }).notNull(),
  description: varchar('description', { length: 500 }).notNull(),
  entryDate: date('entry_date').notNull(),
  paymentMethod: varchar('payment_method', { length: 20 }).notNull().$type<typeof PAYMENT_METHOD[number]>(),
  status: varchar('status', { length: 20 }).notNull().default('CONFIRMED').$type<typeof LEDGER_STATUS[number]>(),
  voidReason: varchar('void_reason', { length: 500 }),
  createdBy: uuid('created_by').references(() => employees.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }),
}, (table) => [
  check('ledger_entries_amount_positive', sql`${table.amount} > 0`),
  check('ledger_entries_void_reason', sql`(${table.status} = 'VOIDED') = (${table.voidReason} IS NOT NULL)`),
  index('idx_ledger_entries_branch_date').on(table.branchId, table.entryDate),
]);

// =============================================================================
// HR TABLES
// =============================================================================

export const attendances = pgTable('attendances', {
  id: uuid('id').primaryKey().defaultRandom(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  employeeId: uuid('employee_id').notNull().references(() => employees.id),
  checkIn: timestamp('check_in', { withTimezone: true }),
  checkOut: timestamp('check_out', { withTimezone: true }),
  workHours: decimal('work_hours', { precision: 5, scale: 2 }),
  branchId: uuid('branch_id').references(() => branches.id),
  locationIp: varchar('location_ip', { length: 50 }),
  locationGps: varchar('location_gps', { length: 255 }),
  checkoutIp: varchar('checkout_ip', { length: 50 }),
  checkoutGps: varchar('checkout_gps', { length: 255 }),
}, (table) => [
  index('idx_attendances_employee').on(table.employeeId),
]);

export const leaveRequests = pgTable('leave_requests', {
  id: uuid('id').primaryKey().defaultRandom(),
  status: varchar('status', { length: 20 }).default('active'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }),
  employeeId: uuid('employee_id').notNull().references(() => employees.id),
  leaveType: varchar('leave_type', { length: 20 }).notNull().$type<typeof LEAVE_TYPE[number]>(),
  startDate: timestamp('start_date', { withTimezone: true }).notNull(),
  endDate: timestamp('end_date', { withTimezone: true }).notNull(),
  leaveStatus: varchar('leave_status', { length: 20 }).default('PENDING').$type<typeof LEAVE_STATUS[number]>(),
  approverId: uuid('approver_id').references(() => employees.id),
  balanceAllocations: jsonb('balance_allocations').$type<{ year: number; days: number }[]>(),
  daysRequested: decimal('days_requested', { precision: 6, scale: 2 }),
  isHalfDay: boolean('is_half_day').default(false),
  halfDayType: varchar('half_day_type', { length: 2 }),
  submittedAt: timestamp('submitted_at', { withTimezone: true }).defaultNow(),
  approvedAt: timestamp('approved_at', { withTimezone: true }),
  approvalNotes: text('approval_notes'),
  reason: text('reason'),
}, (table) => [
  index('idx_leave_requests_employee').on(table.employeeId),
]);

export const leaveBalances = pgTable('leave_balances', {
  id: uuid('id').primaryKey().defaultRandom(),
  status: varchar('status').default('ACTIVE'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow(),
  employeeId: uuid('employee_id').notNull().references(() => employees.id),
  year: integer('year').notNull(),
  leaveType: varchar('leave_type').notNull(),
  totalDays: decimal('total_days').notNull().default('0'),
  usedDays: decimal('used_days').notNull().default('0'),
  pendingDays: decimal('pending_days').notNull().default('0'),
  carriedOverDays: decimal('carried_over_days').notNull().default('0'),
}, table => [
  uniqueIndex('leave_balances_employee_year_type').on(table.employeeId, table.year, table.leaveType),
  check('leave_balances_valid_amounts', sql`${table.totalDays} >= 0 AND ${table.carriedOverDays} >= 0
    AND ${table.pendingDays} >= 0 AND ${table.usedDays} >= 0
    AND ${table.pendingDays} + ${table.usedDays} <= ${table.totalDays} + ${table.carriedOverDays}`),
]);

export const makeupRequests = pgTable('makeup_requests', {
  id: uuid('id').primaryKey().defaultRandom(),
  status: varchar('status').default('ACTIVE'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow(),
  employeeId: uuid('employee_id').notNull().references(() => employees.id),
  branchId: uuid('branch_id').notNull().references(() => branches.id),
  targetDate: date('target_date').notNull(),
  makeupType: varchar('makeup_type').notNull(),
  requestedCheckIn: time('requested_check_in'),
  requestedCheckOut: time('requested_check_out'),
  reason: text('reason').notNull(),
  requestStatus: varchar('request_status').notNull().default('PENDING'),
  approverId: uuid('approver_id').references(() => employees.id),
  approvalNotes: text('approval_notes'),
  approvedAt: timestamp('approved_at', { withTimezone: true }),
  submittedAt: timestamp('submitted_at', { withTimezone: true }).defaultNow(),
});

const approvalLogFields = () => ({
  id: uuid('id').primaryKey().defaultRandom(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  actionBy: uuid('action_by').notNull().references(() => employees.id),
  action: varchar('action').notNull(),
  previousStatus: varchar('previous_status'),
  newStatus: varchar('new_status').notNull(),
  notes: text('notes'),
});

export const leaveApprovalLogs = pgTable('leave_approval_logs', {
  ...approvalLogFields(),
  requestId: uuid('leave_request_id').notNull().references(() => leaveRequests.id),
});

export const makeupApprovalLogs = pgTable('makeup_approval_logs', {
  ...approvalLogFields(),
  requestId: uuid('makeup_request_id').notNull().references(() => makeupRequests.id),
});

// =============================================================================
// CLASS BOOKING SYSTEM
// =============================================================================

export const classes = pgTable('classes', {
  id: uuid('id').primaryKey().defaultRandom(),
  status: varchar('status', { length: 20 }).default('active'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }),
  name: varchar('name', { length: 100 }).notNull(),
  description: text('description'),
  durationMinutes: integer('duration_minutes').notNull().default(60),
  maxCapacity: integer('max_capacity').notNull().default(20),
  instructorId: uuid('instructor_id').references(() => employees.id),
  branchId: uuid('branch_id').notNull().references(() => branches.id),
  category: varchar('category', { length: 50 }).$type<typeof CLASS_CATEGORY[number]>(),
  difficultyLevel: varchar('difficulty_level', { length: 20 }).default('BEGINNER').$type<typeof DIFFICULTY_LEVEL[number]>(),
  imageUrl: varchar('image_url', { length: 500 }),
  isActive: boolean('is_active').default(true),
  requiresCount: boolean('requires_count').default(true),
  countDeduction: integer('count_deduction').default(1),
  nonCancellable: boolean('non_cancellable').notNull().default(false),
}, (table) => [
  index('idx_classes_branch').on(table.branchId),
  index('idx_classes_category').on(table.category, table.isActive),
]);

export const classSchedules = pgTable('class_schedules', {
  id: uuid('id').primaryKey().defaultRandom(),
  status: varchar('status', { length: 20 }).default('active'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }),
  classId: uuid('class_id').notNull().references(() => classes.id, { onDelete: 'cascade' }),
  branchId: uuid('branch_id').notNull().references(() => branches.id),
  instructorId: uuid('instructor_id').references(() => employees.id),
  dayOfWeek: integer('day_of_week').notNull(),
  startTime: time('start_time').notNull(),
  endTime: time('end_time').notNull(),
  room: varchar('room', { length: 50 }),
  maxCapacity: integer('max_capacity'),
  isRecurring: boolean('is_recurring').default(true),
  validFrom: date('valid_from'),
  validUntil: date('valid_until'),
}, (table) => [
  index('idx_schedules_class').on(table.classId),
  uniqueIndex('uq_schedule').on(table.classId, table.branchId, table.dayOfWeek, table.startTime),
]);

export const classSessions = pgTable('class_sessions', {
  id: uuid('id').primaryKey().defaultRandom(),
  status: varchar('status', { length: 20 }).default('active'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }),
  scheduleId: uuid('schedule_id').references(() => classSchedules.id),
  classId: uuid('class_id').notNull().references(() => classes.id, { onDelete: 'cascade' }),
  branchId: uuid('branch_id').notNull().references(() => branches.id),
  instructorId: uuid('instructor_id').references(() => employees.id),
  sessionDate: date('session_date').notNull(),
  startTime: time('start_time').notNull(),
  endTime: time('end_time').notNull(),
  room: varchar('room', { length: 50 }),
  maxCapacity: integer('max_capacity').notNull(),
  currentCount: integer('current_count').default(0),
  waitlistCount: integer('waitlist_count').default(0),
  sessionStatus: varchar('session_status', { length: 20 }).default('SCHEDULED').$type<typeof SESSION_STATUS[number]>(),
  cancelledReason: text('cancelled_reason'),
  cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
  cancelledBy: uuid('cancelled_by'),
}, (table) => [
  index('idx_sessions_date').on(table.branchId, table.sessionDate, table.startTime),
  index('idx_sessions_scheduled').on(table.sessionDate).where(sql`${table.sessionStatus} = 'SCHEDULED'`),
  uniqueIndex('uq_session').on(table.classId, table.branchId, table.sessionDate, table.startTime),
]);

export const cronJobSlots = pgTable('cron_job_slots', {
  name: varchar('name').primaryKey(),
  lastSlot: varchar('last_slot', { length: 16 }).notNull(),
});

export const idempotencyRequests = pgTable('idempotency_requests', {
  id: varchar('id', { length: 64 }).primaryKey(),
  fingerprint: varchar('fingerprint', { length: 64 }).notNull(),
  status: integer('status').notNull(),
  responseBody: text('response_body').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
}, (table) => [index('idx_idempotency_requests_created_at').on(table.createdAt)]);

export const bookings = pgTable('bookings', {
  id: uuid('id').primaryKey().defaultRandom(),
  status: varchar('status', { length: 20 }).default('active'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }),
  sessionId: uuid('session_id').notNull().references(() => classSessions.id, { onDelete: 'cascade' }),
  memberId: uuid('member_id').notNull().references(() => members.id),
  contractId: uuid('contract_id').references(() => contracts.id),
  bookingStatus: varchar('booking_status', { length: 20 }).default('CONFIRMED').$type<typeof BOOKING_STATUS[number]>(),
  waitlistPosition: integer('waitlist_position'),
  bookedAt: timestamp('booked_at', { withTimezone: true }).defaultNow(),
  cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
  cancelReason: text('cancel_reason'),
  attendedAt: timestamp('attended_at', { withTimezone: true }),
  attendanceMethod: varchar('attendance_method', { length: 10 }).$type<'QR' | 'MANUAL'>(),
  countDeducted: boolean('count_deducted').default(false),
  deductedCounts: integer('deducted_counts'),
  recognizedAmount: decimal('recognized_amount', { precision: 12, scale: 2 }),
  attendanceCorrectionReason: varchar('attendance_correction_reason', { length: 500 }),
  // What the member accepted when booking; later changes to the class do not reach it.
  nonCancellable: boolean('non_cancellable').notNull().default(false),
  // Set only when a manager+ booked the member without a valid contract (trial / make-up class).
  overrideReason: text('override_reason'),
  overrideBy: uuid('override_by').references(() => users.id, { onDelete: 'set null' }),
}, (table) => [
  index('idx_bookings_contract_status').on(table.contractId, table.bookingStatus),
  index('idx_bookings_member').on(table.memberId, table.bookingStatus),
  index('idx_bookings_session').on(table.sessionId, table.bookingStatus),
  uniqueIndex('uq_member_session').on(table.sessionId, table.memberId),
  check('bookings_recognized_amount_attended', sql`${table.recognizedAmount} IS NULL
    OR (${table.bookingStatus} IS NOT DISTINCT FROM 'ATTENDED' AND ${table.recognizedAmount} >= 0)`),
]);

// =============================================================================
// CHECK-IN SYSTEM
// =============================================================================

export const CHECKIN_TYPE = ['ENTRY', 'CLASS', 'FACILITY'] as const;

export const checkIns = pgTable('check_ins', {
  id: uuid('id').primaryKey().defaultRandom(),
  status: varchar('status', { length: 20 }).default('active'),
  dateCreated: timestamp('date_created', { withTimezone: true }).defaultNow(),
  dateUpdated: timestamp('date_updated', { withTimezone: true }),
  memberId: uuid('member_id').notNull().references(() => members.id, { onDelete: 'cascade' }),
  branchId: uuid('branch_id').notNull().references(() => branches.id, { onDelete: 'cascade' }),
  contractId: uuid('contract_id').references(() => contracts.id, { onDelete: 'set null' }),
  checkInTime: timestamp('check_in_time', { withTimezone: true }).defaultNow(),
  checkInType: varchar('check_in_type', { length: 20 }).default('ENTRY').$type<typeof CHECKIN_TYPE[number]>(),
  checkInMethod: varchar('check_in_method', { length: 20 }).$type<typeof CHECKIN_METHOD[number]>(),
  processedById: uuid('processed_by_id').references(() => employees.id),
  locationIp: varchar('location_ip', { length: 50 }),
  locationDevice: varchar('location_device', { length: 100 }),
  notes: text('notes'),
}, (table) => [
  // (member, time) serves check-in validation (member + today's range) and also
  // member-only lookups via its leading column, so no separate member_id index (#13)
  index('idx_check_ins_member_branch_time').on(table.memberId, table.branchId, table.checkInTime),
  index('idx_check_ins_member_time').on(table.memberId, table.checkInTime),
  index('idx_check_ins_branch_id').on(table.branchId),
  index('idx_check_ins_time').on(table.checkInTime),
  index('idx_check_ins_branch_time').on(table.branchId, table.checkInTime),
]);

// =============================================================================
// LEADS (潛在客戶)
// =============================================================================

export const LEAD_SOURCE = ['WALK_IN', 'REFERRAL', 'WEBSITE', 'SOCIAL_MEDIA', 'EVENT', 'AD', 'OTHER', 'MEMBER_APP'] as const;
export const LEAD_STATUS = ['NEW', 'CONTACTED', 'QUALIFIED', 'TRIAL', 'NEGOTIATION', 'CONVERTED', 'LOST'] as const;

export const leads = pgTable('leads', {
  id: uuid('id').primaryKey().defaultRandom(),
  status: varchar('status', { length: 20 }).default('active'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }),
  fullName: varchar('full_name', { length: 100 }).notNull(),
  phone: varchar('phone', { length: 20 }),
  email: varchar('email', { length: 100 }),
  source: varchar('source', { length: 30 }).$type<typeof LEAD_SOURCE[number]>(),
  sourceDetail: text('source_detail'),
  branchId: uuid('branch_id').notNull().references(() => branches.id),
  assignedToId: uuid('assigned_to_id').references(() => employees.id),
  leadStatus: varchar('lead_status', { length: 30 }).default('NEW').$type<typeof LEAD_STATUS[number]>(),
  notes: text('notes'),
  interests: jsonb('interests').default([]),
  expectedBudget: decimal('expected_budget', { precision: 10, scale: 2 }),
  convertedMemberId: uuid('converted_member_id').references(() => members.id),
  convertedAt: timestamp('converted_at', { withTimezone: true }),
  campaignId: uuid('campaign_id').references(() => campaigns.id, { onDelete: 'set null' }),
  // The existing member who raised this lead (member app interest); not the conversion result
  memberId: uuid('member_id').references(() => members.id, { onDelete: 'set null' }),
}, (table) => [
  index('idx_leads_campaign').on(table.campaignId),
  index('idx_leads_member').on(table.memberId),
  index('idx_leads_branch').on(table.branchId),
  index('idx_leads_status').on(table.leadStatus),
  index('idx_leads_assigned').on(table.assignedToId),
]);

// =============================================================================
// CAMPAIGNS (行銷活動)
// =============================================================================

export const CAMPAIGN_TYPE = ['PROMOTION', 'REFERRAL', 'SEASONAL', 'MEMBERSHIP', 'EVENT', 'OTHER'] as const;
export const DISCOUNT_TYPE = ['PERCENTAGE', 'FIXED', 'FREE_TRIAL', 'GIFT'] as const;

export const campaigns = pgTable('campaigns', {
  id: uuid('id').primaryKey().defaultRandom(),
  status: varchar('status', { length: 20 }).default('active'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  branchId: uuid('branch_id').references(() => branches.id),
  name: varchar('name', { length: 100 }).notNull(),
  description: text('description'),
  campaignType: varchar('campaign_type', { length: 30 }).$type<typeof CAMPAIGN_TYPE[number]>(),
  startDate: date('start_date').notNull(),
  endDate: date('end_date').notNull(),
  targetAudience: text('target_audience'),
  budget: decimal('budget', { precision: 10, scale: 2 }),
  actualCost: decimal('actual_cost', { precision: 12, scale: 2 }),
  discountType: varchar('discount_type', { length: 30 }).$type<typeof DISCOUNT_TYPE[number]>(),
  discountValue: decimal('discount_value', { precision: 10, scale: 2 }),
  isActive: boolean('is_active').default(true),
  terms: text('terms'),
  createdById: uuid('created_by_id').references(() => employees.id),
}, (table) => [
  index('idx_campaigns_tenant').on(table.tenantId),
  index('idx_campaigns_dates').on(table.startDate, table.endDate),
]);

// =============================================================================
// COUPONS (優惠券)
// =============================================================================

export const COUPON_DISCOUNT_TYPE = ['PERCENTAGE', 'FIXED'] as const;

export const coupons = pgTable('coupons', {
  id: uuid('id').primaryKey().defaultRandom(),
  status: varchar('status', { length: 20 }).default('active'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  branchId: uuid('branch_id').references(() => branches.id),
  campaignId: uuid('campaign_id').references(() => campaigns.id),
  code: varchar('code', { length: 20 }).notNull(),
  name: varchar('name', { length: 100 }).notNull(),
  description: text('description'),
  discountType: varchar('discount_type', { length: 20 }).notNull().$type<typeof COUPON_DISCOUNT_TYPE[number]>(),
  discountValue: decimal('discount_value', { precision: 10, scale: 2 }).notNull(),
  minPurchase: decimal('min_purchase', { precision: 10, scale: 2 }),
  maxDiscount: decimal('max_discount', { precision: 10, scale: 2 }),
  validFrom: date('valid_from').notNull(),
  validUntil: date('valid_until').notNull(),
  usageLimit: integer('usage_limit'),
  usageLimitPerMember: integer('usage_limit_per_member').default(1),
  isActive: boolean('is_active').default(true),
  applicablePlans: jsonb('applicable_plans').default([]),
}, (table) => [
  index('idx_coupons_tenant').on(table.tenantId),
  index('idx_coupons_code').on(table.code),
  uniqueIndex('uq_coupons_code_tenant').on(table.code, table.tenantId),
]);

export const couponUsages = pgTable('coupon_usages', {
  id: uuid('id').primaryKey().defaultRandom(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  couponId: uuid('coupon_id').notNull().references(() => coupons.id, { onDelete: 'cascade' }),
  memberId: uuid('member_id').references(() => members.id),
  contractId: uuid('contract_id').references(() => contracts.id),
  discountAmount: decimal('discount_amount', { precision: 10, scale: 2 }).notNull(),
  usedAt: timestamp('used_at', { withTimezone: true }).defaultNow(),
}, (table) => [
  index('idx_coupon_usages_coupon').on(table.couponId),
  index('idx_coupon_usages_member').on(table.memberId),
]);

// =============================================================================
// NOTIFICATIONS
// =============================================================================

export const NOTIFICATION_PRIORITY = ['LOW', 'NORMAL', 'HIGH', 'URGENT'] as const;

export const notifications = pgTable('notifications', {
  id: uuid('id').primaryKey().defaultRandom(),
  status: varchar('status', { length: 20 }).default('active'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }),
  notificationType: varchar('notification_type', { length: 50 }),
  type: varchar('type', { length: 50 }),
  title: varchar('title', { length: 255 }).notNull(),
  message: text('message'),
  data: text('data'),
  referenceType: varchar('reference_type', { length: 255 }),
  referenceId: uuid('reference_id'),
  branchId: uuid('branch_id').references(() => branches.id),
  targetUserId: uuid('target_user_id').references(() => users.id),
  targetMemberId: uuid('target_member_id').references(() => members.id),
  targetEmployeeId: uuid('target_employee_id').references(() => employees.id),
  recipientType: varchar('recipient_type', { length: 20 }),
  recipientId: uuid('recipient_id'),
  priority: varchar('priority', { length: 20 }).default('NORMAL').$type<typeof NOTIFICATION_PRIORITY[number]>(),
  isRead: boolean('is_read').default(false),
  readStatus: boolean('read_status').default(false),
  readAt: timestamp('read_at', { withTimezone: true }),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  tenantId: uuid('tenant_id').references(() => tenants.id),
}, (table) => [
  index('idx_notifications_branch').on(table.branchId),
  index('idx_notifications_target_employee').on(table.targetEmployeeId),
  index('idx_notifications_tenant').on(table.tenantId),
  index('idx_notifications_recipient').on(table.recipientType, table.recipientId),
  index('idx_notifications_target_member').on(table.targetMemberId, table.createdAt),
  index('idx_notifications_reference').on(table.referenceId),
  index('idx_notifications_pending').on(table.tenantId).where(sql`${table.status} = 'pending'`),
]);

export const pushSubscriptions = pgTable('push_subscriptions', {
  id: uuid('id').primaryKey().defaultRandom(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }),
  userId: uuid('user_id').references(() => users.id),
  memberId: uuid('member_id').references(() => members.id),
  endpoint: text('endpoint').notNull(),
  p256dh: text('p256dh').notNull(),
  auth: text('auth').notNull(),
  userAgent: text('user_agent'),
  isActive: boolean('is_active').default(true),
  errorCount: integer('error_count').default(0),
  notifyBookingReminder: boolean('notify_booking_reminder').default(true),
  notifyClassCancelled: boolean('notify_class_cancelled').default(true),
  notifyContractExpiry: boolean('notify_contract_expiry').default(true),
  tenantId: uuid('tenant_id').references(() => tenants.id),
}, (table) => [
  index('idx_push_subscriptions_member').on(table.memberId),
  index('idx_push_subscriptions_user').on(table.userId),
]);

// =============================================================================
// OTP AUTHENTICATION
// =============================================================================

export const otpTokens = pgTable('otp_tokens', {
  id: uuid('id').primaryKey().defaultRandom(),
  identifier: varchar('identifier', { length: 255 }).notNull(),
  identifierType: varchar('identifier_type', { length: 20 }).notNull().$type<typeof OTP_TYPE[number]>(),
  code: varchar('code', { length: 64 }).notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  attempts: integer('attempts').default(0),
  maxAttempts: integer('max_attempts').default(3),
  verified: boolean('verified').default(false),
  verifiedAt: timestamp('verified_at', { withTimezone: true }),
  ipAddress: inet('ip_address'),
  userAgent: text('user_agent'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
}, (table) => [
  check('otp_tokens_code_hashed', sql`${table.code} ~ '^[0-9a-f]{64}$'`),
]);

export const otpSendLogs = pgTable('otp_send_logs', {
  id: uuid('id').primaryKey().defaultRandom(),
  identifier: varchar('identifier', { length: 255 }).notNull(),
  identifierType: varchar('identifier_type', { length: 20 }).notNull().$type<typeof OTP_TYPE[number]>(),
  sentAt: timestamp('sent_at', { withTimezone: true }).defaultNow(),
  ipAddress: inet('ip_address'),
  success: boolean('success').default(true),
  errorMessage: text('error_message'),
});

// =============================================================================
// BILLING & SUBSCRIPTIONS
// =============================================================================

export const subscriptions = pgTable('subscriptions', {
  id: uuid('id').primaryKey().defaultRandom(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
  planType: varchar('plan_type', { length: 50 }).notNull().$type<typeof TENANT_PLAN[number]>(),
  status: varchar('status', { length: 20 }).notNull().default('active'),
  billingCycle: varchar('billing_cycle', { length: 20 }).notNull().default('monthly').$type<typeof BILLING_CYCLE[number]>(),
  currentPeriodStart: date('current_period_start').notNull(),
  currentPeriodEnd: date('current_period_end').notNull(),
  monthlyPrice: decimal('monthly_price', { precision: 10, scale: 2 }),
  yearlyPrice: decimal('yearly_price', { precision: 10, scale: 2 }),
  metadata: jsonb('metadata').default({}),
}, (table) => [
  index('idx_subscriptions_status_period_end').on(table.status, table.currentPeriodEnd),
  index('idx_subscriptions_tenant').on(table.tenantId),
  index('idx_subscriptions_status').on(table.status),
]);

export const invoices = pgTable('invoices', {
  id: uuid('id').primaryKey().defaultRandom(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
  subscriptionId: uuid('subscription_id').references(() => subscriptions.id, { onDelete: 'set null' }),
  invoiceNumber: varchar('invoice_number', { length: 50 }).unique().notNull(),
  amountSubtotal: decimal('amount_subtotal', { precision: 10, scale: 2 }).notNull(),
  amountTax: decimal('amount_tax', { precision: 10, scale: 2 }).default('0'),
  amountTotal: decimal('amount_total', { precision: 10, scale: 2 }).notNull(),
  currency: varchar('currency', { length: 3 }).default('TWD'),
  status: varchar('status', { length: 20 }).notNull().default('draft'),
  dueDate: date('due_date').notNull(),
  paidAt: timestamp('paid_at', { withTimezone: true }),
  periodStart: date('period_start').notNull(),
  periodEnd: date('period_end').notNull(),
  paymentMethod: varchar('payment_method', { length: 50 }),
  paymentTransactionId: varchar('payment_transaction_id', { length: 100 }),
  lineItems: jsonb('line_items').default([]),
  notes: text('notes'),
  metadata: jsonb('metadata').default({}),
}, (table) => [
  index('idx_invoices_tenant').on(table.tenantId),
  index('idx_invoices_status').on(table.status),
]);

export const usageRecords = pgTable('usage_records', {
  id: uuid('id').primaryKey().defaultRandom(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
  recordDate: date('record_date').notNull().default(sql`CURRENT_DATE`),
  membersCount: integer('members_count').default(0),
  employeesCount: integer('employees_count').default(0),
  branchesCount: integer('branches_count').default(0),
  activeContractsCount: integer('active_contracts_count').default(0),
  dailyRevenue: decimal('daily_revenue', { precision: 12, scale: 2 }).default('0'),
  metadata: jsonb('metadata').default({}),
}, (table) => [
  index('idx_usage_records_tenant').on(table.tenantId),
  uniqueIndex('uq_usage_tenant_date').on(table.tenantId, table.recordDate),
]);

// =============================================================================
// AUDIT LOGS
// =============================================================================

export const auditLogs = pgTable('audit_logs', {
  id: uuid('id').primaryKey().defaultRandom(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  tenantId: uuid('tenant_id'),
  actorType: varchar('actor_type', { length: 20 }),
  operationId: uuid('operation_id'),
  revertsOperationId: uuid('reverts_operation_id'),
  userId: uuid('user_id'),
  employeeId: uuid('employee_id'),
  branchId: uuid('branch_id'),
  action: varchar('action', { length: 50 }).notNull().$type<typeof AUDIT_ACTION[number]>(),
  resourceType: varchar('resource_type', { length: 100 }).notNull(),
  resourceId: uuid('resource_id'),
  description: text('description'),
  ipAddress: inet('ip_address'),
  userAgent: text('user_agent'),
  oldValues: jsonb('old_values'),
  newValues: jsonb('new_values'),
  requestMethod: varchar('request_method', { length: 10 }),
  requestPath: text('request_path'),
  severity: varchar('severity', { length: 20 }).default('info').$type<typeof AUDIT_SEVERITY[number]>(),
  category: varchar('category', { length: 50 }),
  metadata: jsonb('metadata').default({}),
}, (table) => [
  index('idx_audit_logs_tenant').on(table.tenantId),
  index('idx_audit_logs_tenant_date').on(table.tenantId, table.createdAt.desc()),
  index('idx_audit_logs_resource').on(table.resourceType, table.resourceId),
  index('idx_audit_logs_operation').on(table.operationId),
  index('idx_audit_logs_reverts_operation').on(table.revertsOperationId),
  index('idx_audit_logs_user').on(table.userId),
  index('idx_audit_logs_action').on(table.action),
  index('idx_audit_logs_date').on(table.createdAt),
]);

// =============================================================================
// FILES TABLE
// =============================================================================

export const files = pgTable('files', {
  id: uuid('id').primaryKey().defaultRandom(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }),
  tenantId: uuid('tenant_id').references(() => tenants.id, { onDelete: 'cascade' }),
  branchId: uuid('branch_id').references(() => branches.id),
  uploadedBy: uuid('uploaded_by').references(() => users.id),
  filename: varchar('filename', { length: 255 }).notNull(),
  originalFilename: varchar('original_filename', { length: 255 }),
  mimeType: varchar('mime_type', { length: 100 }),
  size: integer('size'),
  storageKey: varchar('storage_key', { length: 500 }).notNull(),
  localContent: text('local_content'),
  folder: varchar('folder', { length: 255 }),
  title: varchar('title', { length: 255 }),
  description: text('description'),
  width: integer('width'),
  height: integer('height'),
  metadata: jsonb('metadata').default({}),
}, (table) => [
  index('idx_files_tenant').on(table.tenantId),
  index('idx_files_folder').on(table.folder),
  check('files_local_content_encrypted', sql`${table.localContent} LIKE 'v1.%'`),
]);

// =============================================================================
// RELATIONS
// =============================================================================

export const usersRelations = relations(users, ({ one, many }) => ({
  employee: one(employees, {
    fields: [users.employeeId],
    references: [employees.id],
  }),
  tenant: one(tenants, {
    fields: [users.tenantId],
    references: [tenants.id],
  }),
  sessions: many(sessions),
}));

export const tenantsRelations = relations(tenants, ({ many }) => ({
  branches: many(branches),
  subscriptions: many(subscriptions),
  invoices: many(invoices),
  usageRecords: many(usageRecords),
}));

export const branchesRelations = relations(branches, ({ one, many }) => ({
  tenant: one(tenants, {
    fields: [branches.tenantId],
    references: [tenants.id],
  }),
  employees: many(employees),
  members: many(members),
  contracts: many(contracts),
  classes: many(classes),
}));

export const employeesRelations = relations(employees, ({ one, many }) => ({
  branch: one(branches, {
    fields: [employees.branchId],
    references: [branches.id],
  }),
  jobTitle: one(jobTitles, {
    fields: [employees.jobTitleId],
    references: [jobTitles.id],
  }),
  user: one(users, {
    fields: [employees.userId],
    references: [users.id],
  }),
  attendances: many(attendances),
  leaveRequests: many(leaveRequests),
}));

export const membersRelations = relations(members, ({ one, many }) => ({
  branch: one(branches, {
    fields: [members.branchId],
    references: [branches.id],
  }),
  salesPerson: one(employees, {
    fields: [members.salesPersonId],
    references: [employees.id],
  }),
  contracts: many(contracts),
  bookings: many(bookings),
  checkIns: many(checkIns),
}));

export const contractsRelations = relations(contracts, ({ one, many }) => ({
  member: one(members, {
    fields: [contracts.memberId],
    references: [members.id],
  }),
  plan: one(membershipPlans, {
    fields: [contracts.planId],
    references: [membershipPlans.id],
  }),
  branch: one(branches, {
    fields: [contracts.branchId],
    references: [branches.id],
  }),
  salesPerson: one(employees, {
    fields: [contracts.salesPersonId],
    references: [employees.id],
  }),
  logs: many(contractLogs),
  payments: many(payments),
}));

export const classesRelations = relations(classes, ({ one, many }) => ({
  branch: one(branches, {
    fields: [classes.branchId],
    references: [branches.id],
  }),
  instructor: one(employees, {
    fields: [classes.instructorId],
    references: [employees.id],
  }),
  schedules: many(classSchedules),
  sessions: many(classSessions),
}));

export const classSessionsRelations = relations(classSessions, ({ one, many }) => ({
  class: one(classes, {
    fields: [classSessions.classId],
    references: [classes.id],
  }),
  schedule: one(classSchedules, {
    fields: [classSessions.scheduleId],
    references: [classSchedules.id],
  }),
  bookings: many(bookings),
}));

export const bookingsRelations = relations(bookings, ({ one }) => ({
  session: one(classSessions, {
    fields: [bookings.sessionId],
    references: [classSessions.id],
  }),
  member: one(members, {
    fields: [bookings.memberId],
    references: [members.id],
  }),
  contract: one(contracts, {
    fields: [bookings.contractId],
    references: [contracts.id],
  }),
}));

// =============================================================================
// LEAD ACTIVITIES (潛在客戶活動記錄)
// =============================================================================

export const LEAD_ACTIVITY_TYPE = ['CALL', 'EMAIL', 'VISIT', 'TRIAL', 'FOLLOW_UP', 'NOTE', 'OTHER', 'STATUS_CHANGE', 'ASSIGNMENT'] as const;

export const leadActivities = pgTable('lead_activities', {
  id: uuid('id').primaryKey().defaultRandom(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  leadId: uuid('lead_id').notNull().references(() => leads.id, { onDelete: 'cascade' }),
  activityType: varchar('activity_type', { length: 30 }).notNull().$type<typeof LEAD_ACTIVITY_TYPE[number]>(),
  content: text('content'),
  createdBy: uuid('created_by').references(() => employees.id),
  oldValue: varchar('old_value', { length: 100 }),
  newValue: varchar('new_value', { length: 100 }),
  tenantId: uuid('tenant_id').references(() => tenants.id),
}, (table) => [
  index('idx_lead_activities_lead').on(table.leadId),
  index('idx_lead_activities_type').on(table.activityType),
]);

export const leadActivitiesRelations = relations(leadActivities, ({ one }) => ({
  lead: one(leads, {
    fields: [leadActivities.leadId],
    references: [leads.id],
  }),
  createdByEmployee: one(employees, {
    fields: [leadActivities.createdBy],
    references: [employees.id],
  }),
}));

export const leadsRelations = relations(leads, ({ one, many }) => ({
  branch: one(branches, {
    fields: [leads.branchId],
    references: [branches.id],
  }),
  assignedTo: one(employees, {
    fields: [leads.assignedToId],
    references: [employees.id],
  }),
  convertedMember: one(members, {
    fields: [leads.convertedMemberId],
    references: [members.id],
  }),
  activities: many(leadActivities),
}));

// =============================================================================
// MEMBER CREDENTIALS (Password Authentication)
// =============================================================================

export const memberCredentials = pgTable('member_credentials', {
  id: uuid('id').primaryKey().defaultRandom(),
  memberId: uuid('member_id').notNull().unique().references(() => members.id, { onDelete: 'cascade' }),
  passwordHash: varchar('password_hash', { length: 255 }).notNull(),
  failedAttempts: integer('failed_attempts').default(0),
  lockedUntil: timestamp('locked_until', { withTimezone: true }),
  passwordResetTokenHash: varchar('password_reset_token_hash', { length: 255 }),
  passwordResetExpiresAt: timestamp('password_reset_expires_at', { withTimezone: true }),
  lastPasswordChangeAt: timestamp('last_password_change_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }),
}, (table) => [
  index('idx_member_credentials_member').on(table.memberId),
]);

// =============================================================================
// MEMBER SOCIAL ACCOUNTS (OAuth)
// =============================================================================

export const SOCIAL_PROVIDER = ['google', 'line', 'apple'] as const;

export const memberOauthStates = pgTable('member_oauth_states', {
  state: varchar('state', { length: 64 }).primaryKey(),
  purpose: varchar('purpose', { length: 8 }).notNull(),
  provider: varchar('provider', { length: 20 }).notNull(),
  memberId: uuid('member_id'),
  tenantId: uuid('tenant_id'),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
}, table => [index('idx_member_oauth_states_expiry').on(table.expiresAt)]);

export const appSpentRefreshTokens = pgTable('app_spent_refresh_tokens', {
  id: varchar('id', { length: 64 }).primaryKey(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
}, table => [index('idx_app_spent_refresh_tokens_expiry').on(table.expiresAt)]);

export const memberRevokedSessions = pgTable('member_revoked_sessions', {
  id: varchar('id', { length: 64 }).primaryKey(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
}, table => [index('idx_member_revoked_sessions_expiry').on(table.expiresAt)]);

export const memberSocialAccounts = pgTable('member_social_accounts', {
  id: uuid('id').primaryKey().defaultRandom(),
  memberId: uuid('member_id').notNull().references(() => members.id, { onDelete: 'cascade' }),
  provider: varchar('provider', { length: 20 }).notNull().$type<typeof SOCIAL_PROVIDER[number]>(),
  providerUserId: varchar('provider_user_id', { length: 255 }).notNull(),
  email: varchar('email', { length: 255 }),
  displayName: varchar('display_name', { length: 255 }),
  avatarUrl: varchar('avatar_url', { length: 500 }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }),
}, (table) => [
  index('idx_member_social_member').on(table.memberId),
  uniqueIndex('uq_member_social_provider').on(table.provider, table.providerUserId),
]);

export const memberSocialAccountsRelations = relations(memberSocialAccounts, ({ one }) => ({
  member: one(members, {
    fields: [memberSocialAccounts.memberId],
    references: [members.id],
  }),
}));

// =============================================================================
// CLASS REVIEWS
// =============================================================================

export const classReviews = pgTable('class_reviews', {
  id: uuid('id').primaryKey().defaultRandom(),
  memberId: uuid('member_id').notNull().references(() => members.id, { onDelete: 'cascade' }),
  classId: uuid('class_id').references(() => classes.id, { onDelete: 'cascade' }),
  sessionId: uuid('session_id').references(() => classSessions.id, { onDelete: 'set null' }),
  bookingId: uuid('booking_id').references(() => bookings.id, { onDelete: 'set null' }),
  coachId: uuid('coach_id').references(() => employees.id, { onDelete: 'set null' }),
  rating: integer('rating').notNull(), // 1-5
  comment: text('comment'),
  isAnonymous: boolean('is_anonymous').default(false),
  isPublic: boolean('is_public').default(true),
  // Moderation
  status: varchar('status', { length: 20 }).default('published'), // draft, published, hidden
  // Response from staff
  staffResponse: text('staff_response'),
  staffResponseAt: timestamp('staff_response_at', { withTimezone: true }),
  // Timestamps
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }),
  tenantId: uuid('tenant_id').references(() => tenants.id),
}, (table) => [
  index('idx_class_reviews_member').on(table.memberId),
  index('idx_class_reviews_class').on(table.classId),
  index('idx_class_reviews_session').on(table.sessionId),
  uniqueIndex('uq_class_review_booking').on(table.bookingId),
]);

export const classReviewsRelations = relations(classReviews, ({ one }) => ({
  member: one(members, {
    fields: [classReviews.memberId],
    references: [members.id],
  }),
  class: one(classes, {
    fields: [classReviews.classId],
    references: [classes.id],
  }),
  session: one(classSessions, {
    fields: [classReviews.sessionId],
    references: [classSessions.id],
  }),
  booking: one(bookings, {
    fields: [classReviews.bookingId],
    references: [bookings.id],
  }),
}));

// =============================================================================
// WORKOUT LOGS
// =============================================================================

export const EXERCISE_CATEGORY = ['STRENGTH', 'CARDIO', 'FLEXIBILITY', 'BALANCE', 'OTHER'] as const;

// Note: This matches the existing database schema
export const workoutLogs = pgTable('workout_logs', {
  id: uuid('id').primaryKey().defaultRandom(),
  memberId: uuid('member_id').notNull().references(() => members.id, { onDelete: 'cascade' }),
  date: date('date').notNull(),
  duration: integer('duration'), // minutes
  calories: integer('calories'),
  exercises: jsonb('exercises'), // [{ name, sets, reps, weight, duration }]
  notes: text('notes'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
}, (table) => [
  index('idx_workout_logs_member').on(table.memberId),
  index('idx_workout_logs_date').on(table.date),
]);

// =============================================================================
// MEMBER GOALS
// =============================================================================

export const GOAL_TYPE = ['WEIGHT_LOSS', 'MUSCLE_GAIN', 'BODY_SHAPE', 'HEALTH', 'OTHER'] as const;
export const GOAL_STATUS = ['IN_PROGRESS', 'ACHIEVED', 'ABANDONED'] as const;

// Note: This matches the existing database schema
export const memberGoals = pgTable('member_goals', {
  id: uuid('id').primaryKey().defaultRandom(),
  memberId: uuid('member_id').notNull().references(() => members.id, { onDelete: 'cascade' }),
  goalType: varchar('goal_type', { length: 20 }).notNull().$type<typeof GOAL_TYPE[number]>(),
  targetValue: jsonb('target_value').notNull(), // { value, unit }
  currentValue: jsonb('current_value'), // { value, unit }
  startDate: date('start_date').notNull(),
  targetDate: date('target_date'),
  status: varchar('status', { length: 20 }).default('IN_PROGRESS').$type<typeof GOAL_STATUS[number]>(),
  notes: text('notes'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }),
}, (table) => [
  index('idx_member_goals_member').on(table.memberId),
  index('idx_member_goals_status').on(table.status),
]);

// =============================================================================
// BODY MEASUREMENTS
// =============================================================================

export const MEASUREMENT_SOURCE = ['MANUAL', 'INBODY', 'APPLE_HEALTH'] as const;

// Note: This matches the existing database schema
export const bodyMeasurements = pgTable('body_measurements', {
  id: uuid('id').primaryKey().defaultRandom(),
  memberId: uuid('member_id').notNull().references(() => members.id, { onDelete: 'cascade' }),
  date: date('date').notNull(),
  weight: real('weight'), // kg
  bodyFat: real('body_fat'), // %
  muscleMass: real('muscle_mass'), // kg
  bmi: real('bmi'),
  source: varchar('source', { length: 20 }).notNull().$type<typeof MEASUREMENT_SOURCE[number]>(),
  rawData: jsonb('raw_data'), // Original data from devices
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
}, (table) => [
  index('idx_body_measurements_member').on(table.memberId),
  index('idx_body_measurements_date').on(table.date),
]);

// =============================================================================
// ISSUE REPORTS
// =============================================================================

export const ISSUE_TYPE = ['EQUIPMENT', 'SERVICE', 'SUGGESTION', 'COMPLAINT'] as const;
export const ISSUE_STATUS = ['SUBMITTED', 'IN_PROGRESS', 'RESOLVED', 'CLOSED'] as const;

// Note: This matches the existing database schema
export const issueReports = pgTable('issue_reports', {
  id: uuid('id').primaryKey().defaultRandom(),
  memberId: uuid('member_id').notNull().references(() => members.id, { onDelete: 'cascade' }),
  branchId: uuid('branch_id').notNull().references(() => branches.id),
  type: varchar('type', { length: 20 }).notNull().$type<typeof ISSUE_TYPE[number]>(),
  title: varchar('title', { length: 100 }).notNull(),
  content: text('content').notNull(),
  attachments: jsonb('attachments'),
  status: varchar('status', { length: 20 }).default('SUBMITTED').$type<typeof ISSUE_STATUS[number]>(),
  assignedTo: uuid('assigned_to').references(() => employees.id, { onDelete: 'set null' }),
  resolution: text('resolution'),
  resolvedAt: timestamp('resolved_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }),
}, (table) => [
  index('idx_issue_reports_member').on(table.memberId),
  index('idx_issue_reports_branch').on(table.branchId),
  index('idx_issue_reports_status').on(table.status),
]);

export const issueStatusLogs = pgTable('issue_status_logs', {
  id: uuid('id').primaryKey().defaultRandom(),
  issueId: uuid('issue_id').notNull().references(() => issueReports.id, { onDelete: 'cascade' }),
  fromStatus: varchar('from_status', { length: 20 }).$type<typeof ISSUE_STATUS[number]>(),
  toStatus: varchar('to_status', { length: 20 }).notNull().$type<typeof ISSUE_STATUS[number]>(),
  note: text('note'),
  changedBy: uuid('changed_by').references(() => employees.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  index('idx_issue_status_logs_issue').on(table.issueId, table.createdAt),
]);

// Per-member weekly workout targets (member-app /fitness). No row = defaults (3 days / 150 min).
export const memberWeeklyTargets = pgTable('member_weekly_targets', {
  id: uuid('id').primaryKey().defaultRandom(),
  memberId: uuid('member_id').notNull().references(() => members.id, { onDelete: 'cascade' }),
  targetDays: integer('target_days').notNull().default(3),
  targetMinutes: integer('target_minutes').notNull().default(150),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  uniqueIndex('uq_member_weekly_targets_member').on(table.memberId),
]);

// =============================================================================
// COACH APP TABLES
// =============================================================================

export const COACH_ROLE = ['PRIMARY', 'SECONDARY'] as const;
export const NOTE_TYPE = ['PROGRESS', 'INJURY', 'PREFERENCE', 'GOAL', 'OTHER'] as const;
export const MATERIAL_TYPE = ['EXERCISE', 'VIDEO', 'DOCUMENT', 'TEMPLATE'] as const;

export const PT_STATUS = ['BOOKED', 'COMPLETED', 'NO_SHOW', 'CANCELLED'] as const;

export const coachAvailability = pgTable('coach_availability', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  coachId: uuid('coach_id').notNull().references(() => employees.id, { onDelete: 'cascade' }),
  teachingBranchId: uuid('teaching_branch_id').references(() => branches.id),
  dayOfWeek: integer('day_of_week').notNull(),
  startTime: time('start_time').notNull(),
  endTime: time('end_time').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  uniqueIndex('uq_coach_availability_start').on(table.coachId, table.dayOfWeek, table.startTime),
]);

export const coachTimeOff = pgTable('coach_time_off', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  coachId: uuid('coach_id').notNull().references(() => employees.id, { onDelete: 'cascade' }),
  offDate: date('off_date').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  uniqueIndex('uq_coach_time_off_date').on(table.coachId, table.offDate),
]);

export const ptSessions = pgTable('pt_sessions', {
  id: uuid('id').primaryKey().defaultRandom(),
  groupId: uuid('group_id'),
  groupSize: integer('group_size').notNull().default(1),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  branchId: uuid('branch_id').notNull().references(() => branches.id),
  coachId: uuid('coach_id').notNull().references(() => employees.id),
  memberId: uuid('member_id').notNull().references(() => members.id, { onDelete: 'cascade' }),
  contractId: uuid('contract_id').notNull().references(() => contracts.id),
  sessionDate: date('session_date').notNull(),
  startTime: time('start_time').notNull(),
  endTime: time('end_time').notNull(),
  status: varchar('status', { length: 20 }).notNull().default('BOOKED').$type<typeof PT_STATUS[number]>(),
  bookedBy: varchar('booked_by', { length: 10 }).notNull().$type<'MEMBER' | 'COACH'>(),
  countDeducted: boolean('count_deducted').notNull().default(false),
  attendedAt: timestamp('attended_at', { withTimezone: true }),
  attendanceCorrectedAt: timestamp('attendance_corrected_at', { withTimezone: true }),
  attendanceMethod: varchar('attendance_method', { length: 10 }).$type<'QR' | 'MANUAL' | 'SIGNATURE'>(),
  recognizedAmount: decimal('recognized_amount', { precision: 12, scale: 2 }),
  attendanceCorrectionReason: varchar('attendance_correction_reason', { length: 500 }),
  cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
  cancelReason: text('cancel_reason'),
  cancelledByType: varchar('cancelled_by_type', { length: 10 }).$type<'MEMBER' | 'COACH' | 'STAFF' | 'SYSTEM'>(),
  notes: text('notes'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  index('idx_pt_sessions_coach_date').on(table.coachId, table.sessionDate),
  index('idx_pt_sessions_member_date').on(table.memberId, table.sessionDate),
  index('idx_pt_sessions_contract').on(table.contractId),
  check('pt_sessions_group_valid', sql`(${table.groupId} IS NULL AND ${table.groupSize} = 1)
    OR (${table.groupId} IS NOT NULL AND ${table.groupSize} BETWEEN 2 AND 4)`),
  check('pt_sessions_recognized_amount_attended', sql`${table.recognizedAmount} IS NULL
    OR (${table.status} = 'COMPLETED' AND ${table.recognizedAmount} >= 0)`),
  uniqueIndex('uq_pt_sessions_booked_start').on(table.coachId, table.sessionDate, table.startTime)
    .where(sql`${table.status} = 'BOOKED' AND ${table.groupId} IS NULL`),
  uniqueIndex('uq_pt_sessions_group_member').on(table.groupId, table.memberId)
    .where(sql`${table.groupId} IS NOT NULL AND ${table.status} <> 'CANCELLED'`),
]);

// The ink a member signed a personal lesson with, encrypted: at most one per lesson and member, hence the shared key.
export const ptSessionSignatures = pgTable('pt_session_signatures', {
  id: uuid('id').primaryKey().references(() => ptSessions.id, { onDelete: 'cascade' }),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
  signature: text('signature').notNull(),
  signedAt: timestamp('signed_at', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  check('pt_session_signatures_encrypted', sql`${table.signature} LIKE 'v1.%'`),
]);

// Coach-Member Assignments (which members are assigned to which coach)
export const coachMemberAssignments = pgTable('coach_member_assignments', {
  id: uuid('id').primaryKey().defaultRandom(),
  coachId: uuid('coach_id').notNull().references(() => employees.id, { onDelete: 'cascade' }),
  memberId: uuid('member_id').notNull().references(() => members.id, { onDelete: 'cascade' }),
  role: varchar('role', { length: 20 }).notNull().default('PRIMARY').$type<typeof COACH_ROLE[number]>(),
  assignedAt: timestamp('assigned_at', { withTimezone: true }).defaultNow(),
  unassignedAt: timestamp('unassigned_at', { withTimezone: true }),
  notes: text('notes'),
  tenantId: uuid('tenant_id').references(() => tenants.id),
}, (table) => [
  index('idx_coach_member_assignments_coach').on(table.coachId),
  index('idx_coach_member_assignments_member').on(table.memberId),
  uniqueIndex('uq_coach_member_assignment').on(table.coachId, table.memberId),
]);

// Coach Notes about Students
export const coachNotes = pgTable('coach_notes', {
  id: uuid('id').primaryKey().defaultRandom(),
  coachId: uuid('coach_id').notNull().references(() => employees.id, { onDelete: 'cascade' }),
  memberId: uuid('member_id').notNull().references(() => members.id, { onDelete: 'cascade' }),
  noteType: varchar('note_type', { length: 20 }).notNull().$type<typeof NOTE_TYPE[number]>(),
  content: text('content').notNull(),
  isPrivate: boolean('is_private').default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }),
  tenantId: uuid('tenant_id').references(() => tenants.id),
}, (table) => [
  index('idx_coach_notes_coach').on(table.coachId),
  index('idx_coach_notes_member').on(table.memberId),
  index('idx_coach_notes_type').on(table.noteType),
  check('coach_notes_content_encrypted', sql`${table.content} ~ '^v[0-9]+[.][A-Za-z0-9_-]{39,}$'`),
]);

// Lesson Plans
export const lessonPlans = pgTable('lesson_plans', {
  id: uuid('id').primaryKey().defaultRandom(),
  coachId: uuid('coach_id').notNull().references(() => employees.id, { onDelete: 'cascade' }),
  title: varchar('title', { length: 255 }).notNull(),
  objectives: jsonb('objectives').default([]),
  warmupExercises: jsonb('warmup_exercises').default([]),
  mainExercises: jsonb('main_exercises').default([]),
  cooldownExercises: jsonb('cooldown_exercises').default([]),
  notes: text('notes'),
  isTemplate: boolean('is_template').default(false),
  templateCategory: varchar('template_category', { length: 50 }),
  difficulty: varchar('difficulty', { length: 20 }),
  durationMinutes: integer('duration_minutes'),
  sessionId: uuid('session_id').references(() => classSessions.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }),
  tenantId: uuid('tenant_id').references(() => tenants.id),
}, (table) => [
  index('idx_lesson_plans_coach').on(table.coachId),
  index('idx_lesson_plans_session').on(table.sessionId),
  index('idx_lesson_plans_template').on(table.isTemplate, table.templateCategory),
]);

// Teaching Materials
export const teachingMaterials = pgTable('teaching_materials', {
  id: uuid('id').primaryKey().defaultRandom(),
  type: varchar('type', { length: 20 }).notNull().$type<typeof MATERIAL_TYPE[number]>(),
  category: varchar('category', { length: 50 }).notNull(),
  name: varchar('name', { length: 255 }).notNull(),
  description: text('description'),
  fileId: uuid('file_id').references(() => files.id, { onDelete: 'set null' }),
  videoUrl: varchar('video_url', { length: 500 }),
  thumbnailUrl: varchar('thumbnail_url', { length: 500 }),
  muscleGroups: jsonb('muscle_groups').default([]),
  equipment: jsonb('equipment').default([]),
  difficulty: varchar('difficulty', { length: 20 }),
  instructions: jsonb('instructions').default([]),
  tips: jsonb('tips').default([]),
  commonMistakes: jsonb('common_mistakes').default([]),
  isActive: boolean('is_active').default(true),
  isPublic: boolean('is_public').notNull().default(false),
  createdBy: uuid('created_by').references(() => employees.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }),
  tenantId: uuid('tenant_id').references(() => tenants.id),
}, (table) => [
  index('idx_teaching_materials_type').on(table.type),
  index('idx_teaching_materials_category').on(table.category),
  index('idx_teaching_materials_tenant').on(table.tenantId),
]);

// Class Records (detailed session attendance/notes by coach)
export const classRecords = pgTable('class_records', {
  id: uuid('id').primaryKey().defaultRandom(),
  bookingId: uuid('booking_id').references(() => bookings.id, { onDelete: 'cascade' }),
  ptSessionId: uuid('pt_session_id').references(() => ptSessions.id, { onDelete: 'cascade' }),
  coachId: uuid('coach_id').notNull().references(() => employees.id),
  classDate: date('class_date').notNull(),
  warmupContent: text('warmup_content'),
  mainContent: jsonb('main_content'), // exercises performed
  cooldownContent: text('cooldown_content'),
  memberCondition: text('member_condition'),
  coachNotes: text('coach_notes'),
  nextPlan: text('next_plan'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }),
}, (table) => [
  index('idx_class_records_booking').on(table.bookingId),
  index('idx_class_records_coach').on(table.coachId),
  uniqueIndex('uq_class_record_booking').on(table.bookingId),
  uniqueIndex('uq_class_record_pt_session').on(table.ptSessionId),
  check('class_records_one_lesson', sql`num_nonnulls(${table.bookingId}, ${table.ptSessionId}) = 1`),
  check('class_records_member_condition_encrypted', sql`${table.memberCondition} ~ '^v[0-9]+[.][A-Za-z0-9_-]{39,}$'`),
  check('class_records_coach_notes_encrypted', sql`${table.coachNotes} ~ '^v[0-9]+[.][A-Za-z0-9_-]{39,}$'`),
]);

// =============================================================================
// COACH APP RELATIONS
// =============================================================================

export const coachMemberAssignmentsRelations = relations(coachMemberAssignments, ({ one }) => ({
  coach: one(employees, {
    fields: [coachMemberAssignments.coachId],
    references: [employees.id],
  }),
  member: one(members, {
    fields: [coachMemberAssignments.memberId],
    references: [members.id],
  }),
}));

export const coachNotesRelations = relations(coachNotes, ({ one }) => ({
  coach: one(employees, {
    fields: [coachNotes.coachId],
    references: [employees.id],
  }),
  member: one(members, {
    fields: [coachNotes.memberId],
    references: [members.id],
  }),
}));

export const lessonPlansRelations = relations(lessonPlans, ({ one }) => ({
  coach: one(employees, {
    fields: [lessonPlans.coachId],
    references: [employees.id],
  }),
  session: one(classSessions, {
    fields: [lessonPlans.sessionId],
    references: [classSessions.id],
  }),
}));

export const teachingMaterialsRelations = relations(teachingMaterials, ({ one }) => ({
  file: one(files, {
    fields: [teachingMaterials.fileId],
    references: [files.id],
  }),
  creator: one(employees, {
    fields: [teachingMaterials.createdBy],
    references: [employees.id],
  }),
}));

export const classRecordsRelations = relations(classRecords, ({ one }) => ({
  booking: one(bookings, {
    fields: [classRecords.bookingId],
    references: [bookings.id],
  }),
  ptSession: one(ptSessions, {
    fields: [classRecords.ptSessionId],
    references: [ptSessions.id],
  }),
  coach: one(employees, {
    fields: [classRecords.coachId],
    references: [employees.id],
  }),
}));

// =============================================================================
// NOTIFICATION SYSTEM TABLES
// =============================================================================

// Branch-specific notification configuration (multi-tenant support)
export const branchNotificationConfig = pgTable('branch_notification_config', {
  id: uuid('id').primaryKey().defaultRandom(),
  branchId: uuid('branch_id').notNull().references(() => branches.id, { onDelete: 'cascade' }),
  // SMS Configuration (Mitake)
  smsEnabled: boolean('sms_enabled').default(false),
  mitakeUsername: varchar('mitake_username', { length: 100 }),
  mitakePassword: varchar('mitake_password', { length: 255 }),
  mitakeApiUrl: varchar('mitake_api_url', { length: 255 }),
  smsCostPerMessage: decimal('sms_cost_per_message', { precision: 6, scale: 2 }).default('0.50'),
  // Timestamps
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }),
  tenantId: uuid('tenant_id').references(() => tenants.id),
}, (table) => [
  uniqueIndex('uq_branch_notification_config_branch').on(table.branchId),
  index('idx_branch_notification_config_tenant').on(table.tenantId),
  check('branch_notification_config_mitake_password_encrypted', sql`${table.mitakePassword} ~ '^v[0-9]+[.][A-Za-z0-9_-]{39,}$'`),
]);

export const branchNotificationConfigRelations = relations(branchNotificationConfig, ({ one }) => ({
  branch: one(branches, {
    fields: [branchNotificationConfig.branchId],
    references: [branches.id],
  }),
}));

// SMS Message Logs
export const SMS_DELIVERY_STATUS = ['pending', 'submitted', 'delivered', 'failed'] as const;

export const smsLogs = pgTable('sms_logs', {
  id: uuid('id').primaryKey().defaultRandom(),
  memberId: uuid('member_id').references(() => members.id, { onDelete: 'set null' }),
  branchId: uuid('branch_id').references(() => branches.id, { onDelete: 'set null' }),
  phoneNumber: varchar('phone_number', { length: 20 }).notNull(),
  notificationType: varchar('notification_type', { length: 50 }).notNull(),
  messageContent: text('message_content').notNull(),
  characterCount: integer('character_count'),
  segmentCount: integer('segment_count'),
  mitakeMsgid: varchar('mitake_msgid', { length: 100 }),
  mitakeStatuscode: varchar('mitake_statuscode', { length: 10 }),
  deliveryStatus: varchar('delivery_status', { length: 20 }).default('pending').$type<typeof SMS_DELIVERY_STATUS[number]>(),
  sentAt: timestamp('sent_at', { withTimezone: true }),
  errorMessage: text('error_message'),
  totalCost: decimal('total_cost', { precision: 10, scale: 2 }),
  referenceType: varchar('reference_type', { length: 50 }),
  referenceId: uuid('reference_id'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  tenantId: uuid('tenant_id').references(() => tenants.id),
}, (table) => [
  index('idx_sms_logs_member').on(table.memberId),
  index('idx_sms_logs_branch').on(table.branchId),
  index('idx_sms_logs_phone').on(table.phoneNumber),
  index('idx_sms_logs_notification_type').on(table.notificationType),
  index('idx_sms_logs_sent_at').on(table.sentAt),
  index('idx_sms_logs_reference').on(table.referenceType, table.referenceId),
]);

export const smsLogsRelations = relations(smsLogs, ({ one }) => ({
  member: one(members, {
    fields: [smsLogs.memberId],
    references: [members.id],
  }),
  branch: one(branches, {
    fields: [smsLogs.branchId],
    references: [branches.id],
  }),
}));

// =============================================================================
// HR MODULE - PAYROLL TABLES
// =============================================================================

export const SALARY_STATUS = ['PENDING', 'APPROVED', 'PAID'] as const;

export const salaryRecords = pgTable('salary_records', {
  id: uuid('id').primaryKey().defaultRandom(),
  employeeId: uuid('employee_id').notNull().references(() => employees.id, { onDelete: 'cascade' }),
  branchId: uuid('branch_id').notNull().references(() => branches.id),
  period: varchar('period', { length: 7 }).notNull(), // YYYY-MM format
  baseSalary: decimal('base_salary', { precision: 12, scale: 2 }).notNull(),
  overtimeHours: decimal('overtime_hours', { precision: 6, scale: 2 }).default('0'),
  overtimePay: decimal('overtime_pay', { precision: 12, scale: 2 }).default('0'),
  calculatedBonus: decimal('calculated_bonus', { precision: 12, scale: 2 }),
  calculatedCommission: decimal('calculated_commission', { precision: 12, scale: 2 }),
  // This slip's monthly rate. Late receipts use the rate from their original month.
  commissionPercent: decimal('commission_percent', { precision: 5, scale: 2 }),
  commissionStartDate: date('commission_start_date'),
  // Amounts a manager set by hand ('commission', 'bonus'): recalculation keeps them
  manualFields: text('manual_fields').array(),
  commissionCarry: decimal('commission_carry', { precision: 12, scale: 2 }).notNull().default('0'),
  commission: decimal('commission', { precision: 12, scale: 2 }).default('0'),
  bonus: decimal('bonus', { precision: 12, scale: 2 }).default('0'),
  deductions: decimal('deductions', { precision: 12, scale: 2 }).default('0'),
  netSalary: decimal('net_salary', { precision: 12, scale: 2 }).notNull(),
  hourlyRate: decimal('hourly_rate', { precision: 8, scale: 2 }),
  workDays: integer('work_days').default(0),
  personalLeaveDeduction: decimal('personal_leave_deduction', { precision: 12, scale: 2 }),
  leaveDays: jsonb('leave_days'), // { annual: 2, sick: 1, ... }
  notes: text('notes'),
  status: varchar('status', { length: 20 }).default('PENDING').$type<typeof SALARY_STATUS[number]>(),
  approvedBy: uuid('approved_by').references(() => employees.id),
  approvedByUserId: uuid('approved_by_user_id').references(() => users.id),
  paidBy: uuid('paid_by').references(() => employees.id),
  paidByUserId: uuid('paid_by_user_id').references(() => users.id),
  approvedAt: timestamp('approved_at', { withTimezone: true }),
  paidAt: timestamp('paid_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }),
  tenantId: uuid('tenant_id').references(() => tenants.id),
}, (table) => [
  index('idx_salary_records_employee').on(table.employeeId),
  index('idx_salary_records_branch').on(table.branchId),
  index('idx_salary_records_period').on(table.period),
  index('idx_salary_records_status').on(table.status),
  uniqueIndex('uq_salary_records_employee_period').on(table.employeeId, table.period),
]);

export const salaryRecordsRelations = relations(salaryRecords, ({ one }) => ({
  employee: one(employees, {
    fields: [salaryRecords.employeeId],
    references: [employees.id],
  }),
  branch: one(branches, {
    fields: [salaryRecords.branchId],
    references: [branches.id],
  }),
  approver: one(employees, {
    fields: [salaryRecords.approvedBy],
    references: [employees.id],
  }),
}));

// Promotion/Transfer Records
export const PROMOTION_TYPE = ['PROMOTION', 'TRANSFER', 'DEMOTION'] as const;

export const promotionRecords = pgTable('promotion_records', {
  id: uuid('id').primaryKey().defaultRandom(),
  employeeId: uuid('employee_id').notNull().references(() => employees.id, { onDelete: 'cascade' }),
  type: varchar('type', { length: 20 }).notNull().$type<typeof PROMOTION_TYPE[number]>(),
  fromJobTitleId: uuid('from_job_title_id').references(() => jobTitles.id),
  toJobTitleId: uuid('to_job_title_id').references(() => jobTitles.id),
  fromBranchId: uuid('from_branch_id').references(() => branches.id),
  toBranchId: uuid('to_branch_id').references(() => branches.id),
  effectiveDate: date('effective_date').notNull(),
  newBaseSalary: decimal('new_base_salary', { precision: 12, scale: 2 }),
  reason: text('reason'),
  createdBy: uuid('created_by').references(() => employees.id),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  tenantId: uuid('tenant_id').references(() => tenants.id),
  appliedAt: timestamp('applied_at', { withTimezone: true }),
}, (table) => [
  index('idx_promotion_records_employee').on(table.employeeId),
  index('idx_promotion_records_type').on(table.type),
  index('idx_promotion_records_effective_date').on(table.effectiveDate),
]);

export const promotionRecordsRelations = relations(promotionRecords, ({ one }) => ({
  employee: one(employees, {
    fields: [promotionRecords.employeeId],
    references: [employees.id],
  }),
  fromJobTitle: one(jobTitles, {
    fields: [promotionRecords.fromJobTitleId],
    references: [jobTitles.id],
  }),
  toJobTitle: one(jobTitles, {
    fields: [promotionRecords.toJobTitleId],
    references: [jobTitles.id],
  }),
}));

// =============================================================================
// HR MODULE - PERFORMANCE REVIEW TABLES
// =============================================================================

export const REVIEW_STATUS = ['DRAFT', 'SUBMITTED', 'REVIEWED', 'APPROVED'] as const;

export const performanceReviews = pgTable('performance_reviews', {
  id: uuid('id').primaryKey().defaultRandom(),
  employeeId: uuid('employee_id').notNull().references(() => employees.id, { onDelete: 'cascade' }),
  creatorUserId: uuid('creator_user_id'),
  creatorEmployeeId: uuid('creator_employee_id'),
  reviewerId: uuid('reviewer_id').references(() => employees.id),
  reviewPeriod: varchar('review_period', { length: 20 }).notNull(), // e.g., "2024-Q1"
  reviewType: varchar('review_type', { length: 20 }).default('MONTHLY'), // MONTHLY, QUARTERLY, ANNUAL
  kpiData: jsonb('kpi_data').default([]), // [{ id, name, weight, target, actual, achievement, unit }]
  scores: jsonb('scores').default({}), // { category1: 4, category2: 5, ... }
  overallScore: decimal('overall_score', { precision: 5, scale: 2 }),
  improvementPlan: text('improvement_plan'),
  reviewerComments: text('reviewer_comments'),
  status: varchar('status', { length: 20 }).default('DRAFT').$type<typeof REVIEW_STATUS[number]>(),
  submittedAt: timestamp('submitted_at', { withTimezone: true }),
  reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
  approvedBy: uuid('approved_by').references(() => employees.id),
  approvedAt: timestamp('approved_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }),
  tenantId: uuid('tenant_id').references(() => tenants.id),
}, (table) => [
  index('idx_performance_reviews_employee').on(table.employeeId),
  index('idx_performance_reviews_reviewer').on(table.reviewerId),
  index('idx_performance_reviews_period').on(table.reviewPeriod),
  index('idx_performance_reviews_status').on(table.status),
  index('idx_performance_reviews_type').on(table.reviewType),
]);

export const performanceReviewsRelations = relations(performanceReviews, ({ one }) => ({
  employee: one(employees, {
    fields: [performanceReviews.employeeId],
    references: [employees.id],
  }),
  reviewer: one(employees, {
    fields: [performanceReviews.reviewerId],
    references: [employees.id],
  }),
  approver: one(employees, {
    fields: [performanceReviews.approvedBy],
    references: [employees.id],
  }),
}));

// =============================================================================
// KPI TEMPLATES
// =============================================================================

export const REVIEW_TYPE = ['MONTHLY', 'QUARTERLY', 'ANNUAL'] as const;

export const kpiTemplates = pgTable('kpi_templates', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: varchar('name', { length: 255 }).notNull(),
  description: text('description'),
  jobTitleId: uuid('job_title_id').references(() => jobTitles.id),
  reviewType: varchar('review_type', { length: 20 }).notNull().$type<typeof REVIEW_TYPE[number]>(),
  kpis: jsonb('kpis').default([]).notNull(), // [{ id, name, weight, target, unit }]
  isDefault: boolean('is_default').default(false),
  isActive: boolean('is_active').default(true),
  createdBy: uuid('created_by').references(() => employees.id),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }),
  tenantId: uuid('tenant_id').references(() => tenants.id),
}, (table) => [
  index('idx_kpi_templates_job_title').on(table.jobTitleId),
  index('idx_kpi_templates_review_type').on(table.reviewType),
  index('idx_kpi_templates_active').on(table.isActive),
]);

export const kpiTemplatesRelations = relations(kpiTemplates, ({ one }) => ({
  jobTitle: one(jobTitles, {
    fields: [kpiTemplates.jobTitleId],
    references: [jobTitles.id],
  }),
  createdByEmployee: one(employees, {
    fields: [kpiTemplates.createdBy],
    references: [employees.id],
  }),
}));

// =============================================================================
// HR MODULE - SHIFT SCHEDULES (班表管理)
// =============================================================================

export const SHIFT_STATUS = ['draft', 'published', 'archived'] as const;
export const WEEKDAY = ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY'] as const;

export const shiftSchedules = pgTable('shift_schedules', {
  id: uuid('id').primaryKey().defaultRandom(),
  status: varchar('status', { length: 20 }).default('published').$type<typeof SHIFT_STATUS[number]>(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }),
  branchId: uuid('branch_id').notNull().references(() => branches.id, { onDelete: 'cascade' }),
  name: varchar('name', { length: 100 }).notNull(),
  startTime: time('start_time').notNull(),
  endTime: time('end_time').notNull(),
  breakStart: time('break_start'),
  breakEnd: time('break_end'),
  gracePeriodMinutes: integer('grace_period_minutes').default(15),
  earlyLeaveMinutes: integer('early_leave_minutes').default(15),
  overtimeStartAfter: time('overtime_start_after'),
  isDefault: boolean('is_default').default(false),
  applicableDays: jsonb('applicable_days').default(['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY']).$type<typeof WEEKDAY[number][]>(),
  tenantId: uuid('tenant_id').references(() => tenants.id),
}, (table) => [
  index('idx_shift_schedules_branch').on(table.branchId),
  index('idx_shift_schedules_status').on(table.status),
  index('idx_shift_schedules_tenant').on(table.tenantId),
]);

export const shiftSchedulesRelations = relations(shiftSchedules, ({ one, many }) => ({
  branch: one(branches, {
    fields: [shiftSchedules.branchId],
    references: [branches.id],
  }),
  employeeShifts: many(employeeShifts),
}));

// Employee Shift Assignments (員工班表指派)
export const employeeShifts = pgTable('employee_shifts', {
  id: uuid('id').primaryKey().defaultRandom(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }),
  employeeId: uuid('employee_id').notNull().references(() => employees.id, { onDelete: 'cascade' }),
  shiftScheduleId: uuid('shift_schedule_id').notNull().references(() => shiftSchedules.id, { onDelete: 'cascade' }),
  effectiveDate: date('effective_date').notNull(),
  endDate: date('end_date'),
  tenantId: uuid('tenant_id').references(() => tenants.id),
}, (table) => [
  index('idx_employee_shifts_employee').on(table.employeeId),
  index('idx_employee_shifts_shift').on(table.shiftScheduleId),
  index('idx_employee_shifts_effective').on(table.effectiveDate),
  index('idx_employee_shifts_tenant').on(table.tenantId),
]);

export const employeeShiftsRelations = relations(employeeShifts, ({ one }) => ({
  employee: one(employees, {
    fields: [employeeShifts.employeeId],
    references: [employees.id],
  }),
  shiftSchedule: one(shiftSchedules, {
    fields: [employeeShifts.shiftScheduleId],
    references: [shiftSchedules.id],
  }),
}));

// Monthly revenue target per branch (war room). month = first day of the month.
// target_amount >= 0 is enforced by the PUT route.
export const revenueTargets = pgTable('revenue_targets', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
  branchId: uuid('branch_id').notNull().references(() => branches.id, { onDelete: 'cascade' }),
  month: date('month').notNull(),
  targetAmount: decimal('target_amount', { precision: 12, scale: 2 }).notNull(),
  createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  uniqueIndex('uq_revenue_targets_tenant_branch_month').on(table.tenantId, table.branchId, table.month),
]);

export const loginFailures = pgTable('login_failures', {
  sourceKey: text('source_key').primaryKey(),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
  memberCredentialId: uuid('member_credential_id').references(() => memberCredentials.id, { onDelete: 'cascade' }),
  attempts: integer('attempts').notNull(),
  lockedUntil: timestamp('locked_until', { withTimezone: true }),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
}, table => [index('login_failures_expiry').on(table.expiresAt)]);

// One row per row of the old system: where it went, plus the whitelisted old values that have no column here. No API reads it.
export const LEGACY_DISPOSITION = ['IMPORTED', 'ARCHIVED', 'REVIEW', 'EXCLUDED'] as const;
export const legacyRecords = pgTable('legacy_records', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  sourceSystem: varchar('source_system', { length: 50 }).notNull(),
  sourceTable: varchar('source_table', { length: 50 }).notNull(),
  sourceKey: varchar('source_key', { length: 200 }).notNull(),
  targetTable: varchar('target_table', { length: 63 }),
  targetId: uuid('target_id'),
  disposition: varchar('disposition', { length: 20 }).notNull().$type<typeof LEGACY_DISPOSITION[number]>(),
  data: jsonb('data').notNull().$type<Record<string, unknown>>(),
  batchId: uuid('batch_id').notNull(),
  importedAt: timestamp('imported_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex('uq_legacy_records_source').on(table.tenantId, table.sourceSystem, table.sourceTable, table.sourceKey),
  index('idx_legacy_records_target').on(table.targetTable, table.targetId),
]);
