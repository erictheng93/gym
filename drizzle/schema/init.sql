CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE TABLE "app_spent_refresh_tokens" (
	"id" varchar(64) PRIMARY KEY NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);

CREATE TABLE "attendances" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now(),
	"employee_id" uuid NOT NULL,
	"check_in" timestamp with time zone,
	"check_out" timestamp with time zone,
	"work_hours" numeric(5, 2),
	"branch_id" uuid,
	"location_ip" varchar(50),
	"location_gps" varchar(255),
	"checkout_ip" varchar(50),
	"checkout_gps" varchar(255)
);

CREATE TABLE "audit_logs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now(),
	"tenant_id" uuid,
	"actor_type" varchar(20),
	"operation_id" uuid,
	"reverts_operation_id" uuid,
	"user_id" uuid,
	"employee_id" uuid,
	"branch_id" uuid,
	"action" varchar(50) NOT NULL,
	"resource_type" varchar(100) NOT NULL,
	"resource_id" uuid,
	"description" text,
	"ip_address" "inet",
	"user_agent" text,
	"old_values" jsonb,
	"new_values" jsonb,
	"request_method" varchar(10),
	"request_path" text,
	"severity" varchar(20) DEFAULT 'info',
	"category" varchar(50),
	"metadata" jsonb DEFAULT '{}'::jsonb
);

CREATE TABLE "body_measurements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"member_id" uuid NOT NULL,
	"date" date NOT NULL,
	"weight" real,
	"body_fat" real,
	"muscle_mass" real,
	"bmi" real,
	"source" varchar(20) NOT NULL,
	"raw_data" jsonb,
	"created_at" timestamp with time zone DEFAULT now()
);

CREATE TABLE "bookings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"status" varchar(20) DEFAULT 'active',
	"created_at" timestamp with time zone DEFAULT now(),
	"updated_at" timestamp with time zone,
	"session_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"contract_id" uuid,
	"booking_status" varchar(20) DEFAULT 'CONFIRMED',
	"waitlist_position" integer,
	"booked_at" timestamp with time zone DEFAULT now(),
	"cancelled_at" timestamp with time zone,
	"cancel_reason" text,
	"attended_at" timestamp with time zone,
	"attendance_method" varchar(10),
	"count_deducted" boolean DEFAULT false,
	"deducted_counts" integer,
	"recognized_amount" numeric(12, 2),
	"attendance_correction_reason" varchar(500),
	"non_cancellable" boolean DEFAULT false NOT NULL,
	"override_reason" text,
	"override_by" uuid,
	CONSTRAINT "bookings_recognized_amount_attended" CHECK ("bookings"."recognized_amount" IS NULL
    OR ("bookings"."booking_status" IS NOT DISTINCT FROM 'ATTENDED' AND "bookings"."recognized_amount" >= 0))
);

CREATE TABLE "branch_notification_config" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"branch_id" uuid NOT NULL,
	"sms_enabled" boolean DEFAULT false,
	"mitake_username" varchar(100),
	"mitake_password" varchar(255),
	"mitake_api_url" varchar(255),
	"sms_cost_per_message" numeric(6, 2) DEFAULT '0.50',
	"created_at" timestamp with time zone DEFAULT now(),
	"updated_at" timestamp with time zone,
	"tenant_id" uuid,
	CONSTRAINT "branch_notification_config_mitake_password_encrypted" CHECK ("branch_notification_config"."mitake_password" ~ '^v[0-9]+[.][A-Za-z0-9_-]{39,}$')
);

CREATE TABLE "branches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"status" varchar(20) DEFAULT 'published',
	"created_at" timestamp with time zone DEFAULT now(),
	"updated_at" timestamp with time zone,
	"name" varchar(255) NOT NULL,
	"code" varchar(20) NOT NULL,
	"type" varchar(20) DEFAULT 'BRANCH' NOT NULL,
	"address" text,
	"phone" varchar(50),
	"tax_id" varchar(20),
	"settings" jsonb DEFAULT '{}'::jsonb,
	"tenant_id" uuid
);

CREATE TABLE "campaigns" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"status" varchar(20) DEFAULT 'active',
	"created_at" timestamp with time zone DEFAULT now(),
	"updated_at" timestamp with time zone,
	"tenant_id" uuid NOT NULL,
	"branch_id" uuid,
	"name" varchar(100) NOT NULL,
	"description" text,
	"campaign_type" varchar(30),
	"start_date" date NOT NULL,
	"end_date" date NOT NULL,
	"target_audience" text,
	"budget" numeric(10, 2),
	"actual_cost" numeric(12, 2),
	"discount_type" varchar(30),
	"discount_value" numeric(10, 2),
	"is_active" boolean DEFAULT true,
	"terms" text,
	"created_by_id" uuid
);

CREATE TABLE "check_ins" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"status" varchar(20) DEFAULT 'active',
	"date_created" timestamp with time zone DEFAULT now(),
	"date_updated" timestamp with time zone,
	"member_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"contract_id" uuid,
	"check_in_time" timestamp with time zone DEFAULT now(),
	"check_in_type" varchar(20) DEFAULT 'ENTRY',
	"check_in_method" varchar(20),
	"processed_by_id" uuid,
	"location_ip" varchar(50),
	"location_device" varchar(100),
	"notes" text
);

CREATE TABLE "class_records" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"booking_id" uuid,
	"pt_session_id" uuid,
	"coach_id" uuid NOT NULL,
	"class_date" date NOT NULL,
	"warmup_content" text,
	"main_content" jsonb,
	"cooldown_content" text,
	"member_condition" text,
	"coach_notes" text,
	"next_plan" text,
	"created_at" timestamp with time zone DEFAULT now(),
	"updated_at" timestamp with time zone,
	CONSTRAINT "class_records_one_lesson" CHECK (num_nonnulls("class_records"."booking_id", "class_records"."pt_session_id") = 1),
	CONSTRAINT "class_records_member_condition_encrypted" CHECK ("class_records"."member_condition" ~ '^v[0-9]+[.][A-Za-z0-9_-]{39,}$'),
	CONSTRAINT "class_records_coach_notes_encrypted" CHECK ("class_records"."coach_notes" ~ '^v[0-9]+[.][A-Za-z0-9_-]{39,}$')
);

CREATE TABLE "class_reviews" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"member_id" uuid NOT NULL,
	"class_id" uuid,
	"session_id" uuid,
	"booking_id" uuid,
	"coach_id" uuid,
	"rating" integer NOT NULL,
	"comment" text,
	"is_anonymous" boolean DEFAULT false,
	"is_public" boolean DEFAULT true,
	"status" varchar(20) DEFAULT 'published',
	"staff_response" text,
	"staff_response_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now(),
	"updated_at" timestamp with time zone,
	"tenant_id" uuid
);

CREATE TABLE "class_schedules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"status" varchar(20) DEFAULT 'active',
	"created_at" timestamp with time zone DEFAULT now(),
	"updated_at" timestamp with time zone,
	"class_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"instructor_id" uuid,
	"day_of_week" integer NOT NULL,
	"start_time" time NOT NULL,
	"end_time" time NOT NULL,
	"room" varchar(50),
	"max_capacity" integer,
	"is_recurring" boolean DEFAULT true,
	"valid_from" date,
	"valid_until" date
);

CREATE TABLE "class_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"status" varchar(20) DEFAULT 'active',
	"created_at" timestamp with time zone DEFAULT now(),
	"updated_at" timestamp with time zone,
	"schedule_id" uuid,
	"class_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"instructor_id" uuid,
	"session_date" date NOT NULL,
	"start_time" time NOT NULL,
	"end_time" time NOT NULL,
	"room" varchar(50),
	"max_capacity" integer NOT NULL,
	"current_count" integer DEFAULT 0,
	"waitlist_count" integer DEFAULT 0,
	"session_status" varchar(20) DEFAULT 'SCHEDULED',
	"cancelled_reason" text,
	"cancelled_at" timestamp with time zone,
	"cancelled_by" uuid
);

CREATE TABLE "classes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"status" varchar(20) DEFAULT 'active',
	"created_at" timestamp with time zone DEFAULT now(),
	"updated_at" timestamp with time zone,
	"name" varchar(100) NOT NULL,
	"description" text,
	"duration_minutes" integer DEFAULT 60 NOT NULL,
	"max_capacity" integer DEFAULT 20 NOT NULL,
	"instructor_id" uuid,
	"branch_id" uuid NOT NULL,
	"category" varchar(50),
	"difficulty_level" varchar(20) DEFAULT 'BEGINNER',
	"image_url" varchar(500),
	"is_active" boolean DEFAULT true,
	"requires_count" boolean DEFAULT true,
	"count_deduction" integer DEFAULT 1,
	"non_cancellable" boolean DEFAULT false NOT NULL
);

CREATE TABLE "coach_availability" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"coach_id" uuid NOT NULL,
	"teaching_branch_id" uuid,
	"day_of_week" integer NOT NULL,
	"start_time" time NOT NULL,
	"end_time" time NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE "coach_member_assignments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"coach_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"role" varchar(20) DEFAULT 'PRIMARY' NOT NULL,
	"assigned_at" timestamp with time zone DEFAULT now(),
	"unassigned_at" timestamp with time zone,
	"notes" text,
	"tenant_id" uuid
);

CREATE TABLE "coach_notes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"coach_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"note_type" varchar(20) NOT NULL,
	"content" text NOT NULL,
	"is_private" boolean DEFAULT false,
	"created_at" timestamp with time zone DEFAULT now(),
	"updated_at" timestamp with time zone,
	"tenant_id" uuid,
	CONSTRAINT "coach_notes_content_encrypted" CHECK ("coach_notes"."content" ~ '^v[0-9]+[.][A-Za-z0-9_-]{39,}$')
);

CREATE TABLE "coach_time_off" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"coach_id" uuid NOT NULL,
	"off_date" date NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE "contract_logs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"status" varchar(20) DEFAULT 'active',
	"date_created" timestamp with time zone DEFAULT now(),
	"contract_id" uuid NOT NULL,
	"log_type" varchar(20) NOT NULL,
	"start_date" date,
	"end_date" date,
	"days_affected" integer,
	"reason" text,
	"created_by_employee" uuid,
	"branch_id" uuid,
	"original_member_id" uuid,
	"target_member_id" uuid,
	"tenant_id" uuid
);

CREATE TABLE "contract_receivables" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"contract_id" uuid NOT NULL,
	"due_date" date NOT NULL,
	"amount" numeric(12, 2) NOT NULL,
	"written_off_amount" numeric(12, 2) DEFAULT '0' NOT NULL,
	"written_off_reason" varchar(500),
	"written_off_at" timestamp with time zone,
	"written_off_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone,
	CONSTRAINT "contract_receivables_amount_positive" CHECK ("contract_receivables"."amount" > 0),
	CONSTRAINT "contract_receivables_written_off_valid" CHECK ("contract_receivables"."written_off_amount" BETWEEN 0 AND "contract_receivables"."amount")
);

CREATE TABLE "contract_templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" varchar(100) NOT NULL,
	"plan_type" varchar(20) NOT NULL,
	"version" integer NOT NULL,
	"body" text NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid
);

CREATE TABLE "contracts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"template_id" uuid,
	"contract_no" varchar(30) NOT NULL,
	"member_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"sales_person_id" uuid,
	"status" varchar(20) DEFAULT 'published' NOT NULL,
	"sign_date" date,
	"review_delivered_on" date,
	"start_date" date NOT NULL,
	"original_end_date" date NOT NULL,
	"end_date" date NOT NULL,
	"sold_counts" integer,
	"remaining_counts" integer,
	"total_amount" numeric(12, 2) NOT NULL,
	"paid_amount" numeric(12, 2) DEFAULT '0' NOT NULL,
	"payment_status" varchar(20) DEFAULT 'UNPAID' NOT NULL,
	"guardian_name" varchar(100),
	"guardian_phone" varchar(50),
	"guardian_signature" uuid,
	"digital_signature" uuid,
	"contract_pdf" uuid,
	"transferred_from_contract_id" uuid,
	"terms_accepted" boolean DEFAULT false NOT NULL,
	"notes" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now(),
	"updated_at" timestamp with time zone,
	"tenant_id" uuid NOT NULL,
	CONSTRAINT "contracts_contract_no_unique" UNIQUE("contract_no"),
	CONSTRAINT "contracts_guardian_complete" CHECK (num_nonnulls(guardian_name, guardian_phone, guardian_signature) IN (0, 3)),
	CONSTRAINT "contracts_sold_counts_valid" CHECK ("contracts"."sold_counts" >= 0 AND "contracts"."remaining_counts" <= "contracts"."sold_counts")
);

CREATE TABLE "coupon_usages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now(),
	"coupon_id" uuid NOT NULL,
	"member_id" uuid,
	"contract_id" uuid,
	"discount_amount" numeric(10, 2) NOT NULL,
	"used_at" timestamp with time zone DEFAULT now()
);

CREATE TABLE "coupons" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"status" varchar(20) DEFAULT 'active',
	"created_at" timestamp with time zone DEFAULT now(),
	"updated_at" timestamp with time zone,
	"tenant_id" uuid NOT NULL,
	"branch_id" uuid,
	"campaign_id" uuid,
	"code" varchar(20) NOT NULL,
	"name" varchar(100) NOT NULL,
	"description" text,
	"discount_type" varchar(20) NOT NULL,
	"discount_value" numeric(10, 2) NOT NULL,
	"min_purchase" numeric(10, 2),
	"max_discount" numeric(10, 2),
	"valid_from" date NOT NULL,
	"valid_until" date NOT NULL,
	"usage_limit" integer,
	"usage_limit_per_member" integer DEFAULT 1,
	"is_active" boolean DEFAULT true,
	"applicable_plans" jsonb DEFAULT '[]'::jsonb
);

CREATE TABLE "cron_job_slots" (
	"name" varchar PRIMARY KEY NOT NULL,
	"last_slot" varchar(16) NOT NULL
);

CREATE TABLE "employee_branches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"other_branch_id" uuid NOT NULL,
	"can_teach" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE "employee_shifts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now(),
	"updated_at" timestamp with time zone,
	"employee_id" uuid NOT NULL,
	"shift_schedule_id" uuid NOT NULL,
	"effective_date" date NOT NULL,
	"end_date" date,
	"tenant_id" uuid
);

CREATE TABLE "employees" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid,
	"branch_id" uuid NOT NULL,
	"job_title_id" uuid NOT NULL,
	"employee_code" varchar(20) NOT NULL,
	"full_name" varchar(100) NOT NULL,
	"phone" varchar(50),
	"email" varchar(255),
	"status" varchar(20) DEFAULT 'ACTIVE' NOT NULL,
	"employment_type" varchar(20) NOT NULL,
	"hire_date" date NOT NULL,
	"resign_date" date,
	"basic_salary" numeric(12, 2),
	"custom_permissions" jsonb,
	"created_at" timestamp with time zone DEFAULT now(),
	"updated_at" timestamp with time zone,
	"tenant_id" uuid
);

CREATE TABLE "files" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now(),
	"updated_at" timestamp with time zone,
	"tenant_id" uuid,
	"branch_id" uuid,
	"uploaded_by" uuid,
	"filename" varchar(255) NOT NULL,
	"original_filename" varchar(255),
	"mime_type" varchar(100),
	"size" integer,
	"storage_key" varchar(500) NOT NULL,
	"local_content" text,
	"folder" varchar(255),
	"title" varchar(255),
	"description" text,
	"width" integer,
	"height" integer,
	"metadata" jsonb DEFAULT '{}'::jsonb,
	CONSTRAINT "files_local_content_encrypted" CHECK ("files"."local_content" LIKE 'v1.%')
);

CREATE TABLE "idempotency_requests" (
	"id" varchar(64) PRIMARY KEY NOT NULL,
	"fingerprint" varchar(64) NOT NULL,
	"status" integer NOT NULL,
	"response_body" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE "invoices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now(),
	"updated_at" timestamp with time zone,
	"tenant_id" uuid NOT NULL,
	"subscription_id" uuid,
	"invoice_number" varchar(50) NOT NULL,
	"amount_subtotal" numeric(10, 2) NOT NULL,
	"amount_tax" numeric(10, 2) DEFAULT '0',
	"amount_total" numeric(10, 2) NOT NULL,
	"currency" varchar(3) DEFAULT 'TWD',
	"status" varchar(20) DEFAULT 'draft' NOT NULL,
	"due_date" date NOT NULL,
	"paid_at" timestamp with time zone,
	"period_start" date NOT NULL,
	"period_end" date NOT NULL,
	"payment_method" varchar(50),
	"payment_transaction_id" varchar(100),
	"line_items" jsonb DEFAULT '[]'::jsonb,
	"notes" text,
	"metadata" jsonb DEFAULT '{}'::jsonb,
	CONSTRAINT "invoices_invoice_number_unique" UNIQUE("invoice_number")
);

CREATE TABLE "issue_reports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"member_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"type" varchar(20) NOT NULL,
	"title" varchar(100) NOT NULL,
	"content" text NOT NULL,
	"attachments" jsonb,
	"status" varchar(20) DEFAULT 'SUBMITTED',
	"assigned_to" uuid,
	"resolution" text,
	"resolved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now(),
	"updated_at" timestamp with time zone
);

CREATE TABLE "issue_status_logs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"issue_id" uuid NOT NULL,
	"from_status" varchar(20),
	"to_status" varchar(20) NOT NULL,
	"note" text,
	"changed_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE "job_titles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now(),
	"name" varchar(100) NOT NULL,
	"code" varchar(20) NOT NULL,
	"description" text,
	"level" integer DEFAULT 0,
	"sort" integer,
	"permissions_config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"tenant_id" uuid
);

CREATE TABLE "kpi_templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" varchar(255) NOT NULL,
	"description" text,
	"job_title_id" uuid,
	"review_type" varchar(20) NOT NULL,
	"kpis" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"is_default" boolean DEFAULT false,
	"is_active" boolean DEFAULT true,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now(),
	"updated_at" timestamp with time zone,
	"tenant_id" uuid
);

CREATE TABLE "lead_activities" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now(),
	"lead_id" uuid NOT NULL,
	"activity_type" varchar(30) NOT NULL,
	"content" text,
	"created_by" uuid,
	"old_value" varchar(100),
	"new_value" varchar(100),
	"tenant_id" uuid
);

CREATE TABLE "leads" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"status" varchar(20) DEFAULT 'active',
	"created_at" timestamp with time zone DEFAULT now(),
	"updated_at" timestamp with time zone,
	"full_name" varchar(100) NOT NULL,
	"phone" varchar(20),
	"email" varchar(100),
	"source" varchar(30),
	"source_detail" text,
	"branch_id" uuid NOT NULL,
	"assigned_to_id" uuid,
	"lead_status" varchar(30) DEFAULT 'NEW',
	"notes" text,
	"interests" jsonb DEFAULT '[]'::jsonb,
	"expected_budget" numeric(10, 2),
	"converted_member_id" uuid,
	"converted_at" timestamp with time zone,
	"campaign_id" uuid,
	"member_id" uuid
);

CREATE TABLE "leave_approval_logs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now(),
	"action_by" uuid NOT NULL,
	"action" varchar NOT NULL,
	"previous_status" varchar,
	"new_status" varchar NOT NULL,
	"notes" text,
	"leave_request_id" uuid NOT NULL
);

CREATE TABLE "leave_balances" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"status" varchar DEFAULT 'ACTIVE',
	"created_at" timestamp with time zone DEFAULT now(),
	"updated_at" timestamp with time zone DEFAULT now(),
	"employee_id" uuid NOT NULL,
	"year" integer NOT NULL,
	"leave_type" varchar NOT NULL,
	"total_days" numeric DEFAULT '0' NOT NULL,
	"used_days" numeric DEFAULT '0' NOT NULL,
	"pending_days" numeric DEFAULT '0' NOT NULL,
	"carried_over_days" numeric DEFAULT '0' NOT NULL,
	CONSTRAINT "leave_balances_valid_amounts" CHECK ("leave_balances"."total_days" >= 0 AND "leave_balances"."carried_over_days" >= 0
    AND "leave_balances"."pending_days" >= 0 AND "leave_balances"."used_days" >= 0
    AND "leave_balances"."pending_days" + "leave_balances"."used_days" <= "leave_balances"."total_days" + "leave_balances"."carried_over_days")
);

CREATE TABLE "leave_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"status" varchar(20) DEFAULT 'active',
	"created_at" timestamp with time zone DEFAULT now(),
	"updated_at" timestamp with time zone,
	"employee_id" uuid NOT NULL,
	"leave_type" varchar(20) NOT NULL,
	"start_date" timestamp with time zone NOT NULL,
	"end_date" timestamp with time zone NOT NULL,
	"leave_status" varchar(20) DEFAULT 'PENDING',
	"approver_id" uuid,
	"balance_allocations" jsonb,
	"days_requested" numeric(6, 2),
	"is_half_day" boolean DEFAULT false,
	"half_day_type" varchar(2),
	"submitted_at" timestamp with time zone DEFAULT now(),
	"approved_at" timestamp with time zone,
	"approval_notes" text,
	"reason" text
);

CREATE TABLE "ledger_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"direction" varchar(20) NOT NULL,
	"category" varchar(30) NOT NULL,
	"amount" numeric(12, 2) NOT NULL,
	"description" varchar(500) NOT NULL,
	"entry_date" date NOT NULL,
	"payment_method" varchar(20) NOT NULL,
	"status" varchar(20) DEFAULT 'CONFIRMED' NOT NULL,
	"void_reason" varchar(500),
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone,
	CONSTRAINT "ledger_entries_amount_positive" CHECK ("ledger_entries"."amount" > 0),
	CONSTRAINT "ledger_entries_void_reason" CHECK (("ledger_entries"."status" = 'VOIDED') = ("ledger_entries"."void_reason" IS NOT NULL))
);

CREATE TABLE "legacy_contract_documents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"contract_id" uuid,
	"coach_employee_id" uuid,
	"title" varchar(255) NOT NULL,
	"content" text NOT NULL,
	"signature" text NOT NULL,
	"signed_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"link_reason" varchar(500),
	CONSTRAINT "legacy_contract_documents_encrypted" CHECK ("legacy_contract_documents"."content" LIKE 'v1.%' AND "legacy_contract_documents"."signature" LIKE 'v1.%'),
	CONSTRAINT "legacy_contract_documents_link_reason" CHECK ("legacy_contract_documents"."contract_id" IS NULL OR "legacy_contract_documents"."link_reason" IS NOT NULL)
);

CREATE TABLE "legacy_records" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"source_system" varchar(50) NOT NULL,
	"source_table" varchar(50) NOT NULL,
	"source_key" varchar(200) NOT NULL,
	"target_table" varchar(63),
	"target_id" uuid,
	"disposition" varchar(20) NOT NULL,
	"data" jsonb NOT NULL,
	"batch_id" uuid NOT NULL,
	"imported_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE "lesson_plans" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"coach_id" uuid NOT NULL,
	"title" varchar(255) NOT NULL,
	"objectives" jsonb DEFAULT '[]'::jsonb,
	"warmup_exercises" jsonb DEFAULT '[]'::jsonb,
	"main_exercises" jsonb DEFAULT '[]'::jsonb,
	"cooldown_exercises" jsonb DEFAULT '[]'::jsonb,
	"notes" text,
	"is_template" boolean DEFAULT false,
	"template_category" varchar(50),
	"difficulty" varchar(20),
	"duration_minutes" integer,
	"session_id" uuid,
	"created_at" timestamp with time zone DEFAULT now(),
	"updated_at" timestamp with time zone,
	"tenant_id" uuid
);

CREATE TABLE "login_failures" (
	"source_key" text PRIMARY KEY NOT NULL,
	"user_id" uuid,
	"member_credential_id" uuid,
	"attempts" integer NOT NULL,
	"locked_until" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL
);

CREATE TABLE "makeup_approval_logs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now(),
	"action_by" uuid NOT NULL,
	"action" varchar NOT NULL,
	"previous_status" varchar,
	"new_status" varchar NOT NULL,
	"notes" text,
	"makeup_request_id" uuid NOT NULL
);

CREATE TABLE "makeup_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"status" varchar DEFAULT 'ACTIVE',
	"created_at" timestamp with time zone DEFAULT now(),
	"updated_at" timestamp with time zone DEFAULT now(),
	"employee_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"target_date" date NOT NULL,
	"makeup_type" varchar NOT NULL,
	"requested_check_in" time,
	"requested_check_out" time,
	"reason" text NOT NULL,
	"request_status" varchar DEFAULT 'PENDING' NOT NULL,
	"approver_id" uuid,
	"approval_notes" text,
	"approved_at" timestamp with time zone,
	"submitted_at" timestamp with time zone DEFAULT now()
);

CREATE TABLE "member_branches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"other_branch_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE "member_credentials" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"member_id" uuid NOT NULL,
	"password_hash" varchar(255) NOT NULL,
	"failed_attempts" integer DEFAULT 0,
	"locked_until" timestamp with time zone,
	"password_reset_token_hash" varchar(255),
	"password_reset_expires_at" timestamp with time zone,
	"last_password_change_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now(),
	"updated_at" timestamp with time zone,
	CONSTRAINT "member_credentials_member_id_unique" UNIQUE("member_id")
);

CREATE TABLE "member_goals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"member_id" uuid NOT NULL,
	"goal_type" varchar(20) NOT NULL,
	"target_value" jsonb NOT NULL,
	"current_value" jsonb,
	"start_date" date NOT NULL,
	"target_date" date,
	"status" varchar(20) DEFAULT 'IN_PROGRESS',
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now(),
	"updated_at" timestamp with time zone
);

CREATE TABLE "member_oauth_states" (
	"state" varchar(64) PRIMARY KEY NOT NULL,
	"purpose" varchar(8) NOT NULL,
	"provider" varchar(20) NOT NULL,
	"member_id" uuid,
	"tenant_id" uuid,
	"expires_at" timestamp with time zone NOT NULL
);

CREATE TABLE "member_revoked_sessions" (
	"id" varchar(64) PRIMARY KEY NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);

CREATE TABLE "member_social_accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"member_id" uuid NOT NULL,
	"provider" varchar(20) NOT NULL,
	"provider_user_id" varchar(255) NOT NULL,
	"email" varchar(255),
	"display_name" varchar(255),
	"avatar_url" varchar(500),
	"created_at" timestamp with time zone DEFAULT now(),
	"updated_at" timestamp with time zone
);

CREATE TABLE "member_weekly_targets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"member_id" uuid NOT NULL,
	"target_days" integer DEFAULT 3 NOT NULL,
	"target_minutes" integer DEFAULT 150 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE "members" (
	"token_version" integer DEFAULT 0 NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"member_code" varchar(20) NOT NULL,
	"full_name" varchar(100) NOT NULL,
	"phone" varchar(50) NOT NULL,
	"normalized_phone" text GENERATED ALWAYS AS (nullif(regexp_replace(regexp_replace("phone", '[[:space:]()-]', '', 'g'), '^([+]|00)?8860?(9[0-9]{8})$', '0\2'), '')) STORED,
	"email" varchar(255),
	"gender" varchar(10),
	"birthday" date,
	"id_number" text,
	"address" text,
	"emergency_contact" varchar(100),
	"emergency_phone" varchar(50),
	"branch_id" uuid NOT NULL,
	"sales_person_id" uuid,
	"status" varchar(20) DEFAULT 'ACTIVE' NOT NULL,
	"join_date" date NOT NULL,
	"tags" jsonb,
	"notification_preferences" jsonb,
	"notes" text,
	"avatar" uuid,
	"height" real,
	"created_at" timestamp with time zone DEFAULT now(),
	"updated_at" timestamp with time zone,
	"tenant_id" uuid NOT NULL,
	CONSTRAINT "members_member_code_unique" UNIQUE("member_code"),
	CONSTRAINT "members_id_number_encrypted" CHECK ("members"."id_number" ~ '^v[0-9]+[.][A-Za-z0-9_-]{39,}$'),
	CONSTRAINT "members_phone_valid_tw_mobile" CHECK ("members"."normalized_phone" !~ '^([+]|00)?8860?9')
);

CREATE TABLE "membership_plans" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" varchar(100) NOT NULL,
	"code" varchar(20) NOT NULL,
	"type" varchar(20) NOT NULL,
	"description" text,
	"duration_months" integer,
	"class_counts" integer,
	"days_per_count" integer DEFAULT 7 NOT NULL,
	"group_size" integer DEFAULT 1 NOT NULL,
	"includes_group_classes" boolean DEFAULT true NOT NULL,
	"price" numeric(12, 2) NOT NULL,
	"allow_pause" boolean DEFAULT false NOT NULL,
	"max_pause_days" integer,
	"allow_transfer" boolean DEFAULT false NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"sort" integer,
	"created_at" timestamp with time zone DEFAULT now(),
	"updated_at" timestamp with time zone,
	"tenant_id" uuid,
	"branch_id" uuid,
	CONSTRAINT "membership_plans_days_per_count_valid" CHECK ("membership_plans"."days_per_count" BETWEEN 1 AND 365),
	CONSTRAINT "membership_plans_group_size_valid" CHECK ("membership_plans"."group_size" BETWEEN 1 AND 4),
	CONSTRAINT "membership_plans_term_valid" CHECK ("membership_plans"."type" <> 'COUNT_BASED' OR "membership_plans"."class_counts"::bigint * "membership_plans"."days_per_count" <= 3650)
);

CREATE TABLE "notifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"status" varchar(20) DEFAULT 'active',
	"created_at" timestamp with time zone DEFAULT now(),
	"updated_at" timestamp with time zone,
	"notification_type" varchar(50),
	"type" varchar(50),
	"title" varchar(255) NOT NULL,
	"message" text,
	"data" text,
	"reference_type" varchar(255),
	"reference_id" uuid,
	"branch_id" uuid,
	"target_user_id" uuid,
	"target_member_id" uuid,
	"target_employee_id" uuid,
	"recipient_type" varchar(20),
	"recipient_id" uuid,
	"priority" varchar(20) DEFAULT 'NORMAL',
	"is_read" boolean DEFAULT false,
	"read_status" boolean DEFAULT false,
	"read_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"tenant_id" uuid
);

CREATE TABLE "otp_send_logs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"identifier" varchar(255) NOT NULL,
	"identifier_type" varchar(20) NOT NULL,
	"sent_at" timestamp with time zone DEFAULT now(),
	"ip_address" "inet",
	"success" boolean DEFAULT true,
	"error_message" text
);

CREATE TABLE "otp_tokens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"identifier" varchar(255) NOT NULL,
	"identifier_type" varchar(20) NOT NULL,
	"code" varchar(64) NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"attempts" integer DEFAULT 0,
	"max_attempts" integer DEFAULT 3,
	"verified" boolean DEFAULT false,
	"verified_at" timestamp with time zone,
	"ip_address" "inet",
	"user_agent" text,
	"created_at" timestamp with time zone DEFAULT now(),
	CONSTRAINT "otp_tokens_code_hashed" CHECK ("otp_tokens"."code" ~ '^[0-9a-f]{64}$')
);

CREATE TABLE "payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"contract_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"amount" numeric(10, 2) NOT NULL,
	"payment_method" varchar(20) NOT NULL,
	"commission_employee_id" uuid,
	"commission_period" varchar(7),
	"commission_clawback" jsonb,
	"payment_date" timestamp with time zone DEFAULT now() NOT NULL,
	"type" varchar(20) DEFAULT 'INCOME' NOT NULL,
	"status" varchar(20) DEFAULT 'COMPLETED' NOT NULL,
	"receipt_no" varchar(100),
	"notes" varchar(255),
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"tenant_id" uuid NOT NULL,
	CONSTRAINT "payments_amount_valid" CHECK ("payments"."amount" > 0 OR ("payments"."type" = 'REFUND' AND "payments"."amount" < 0))
);

CREATE TABLE "performance_reviews" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"employee_id" uuid NOT NULL,
	"creator_user_id" uuid,
	"creator_employee_id" uuid,
	"reviewer_id" uuid,
	"review_period" varchar(20) NOT NULL,
	"review_type" varchar(20) DEFAULT 'MONTHLY',
	"kpi_data" jsonb DEFAULT '[]'::jsonb,
	"scores" jsonb DEFAULT '{}'::jsonb,
	"overall_score" numeric(5, 2),
	"improvement_plan" text,
	"reviewer_comments" text,
	"status" varchar(20) DEFAULT 'DRAFT',
	"submitted_at" timestamp with time zone,
	"reviewed_at" timestamp with time zone,
	"approved_by" uuid,
	"approved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now(),
	"updated_at" timestamp with time zone,
	"tenant_id" uuid
);

CREATE TABLE "promotion_records" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"employee_id" uuid NOT NULL,
	"type" varchar(20) NOT NULL,
	"from_job_title_id" uuid,
	"to_job_title_id" uuid,
	"from_branch_id" uuid,
	"to_branch_id" uuid,
	"effective_date" date NOT NULL,
	"new_base_salary" numeric(12, 2),
	"reason" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now(),
	"tenant_id" uuid,
	"applied_at" timestamp with time zone
);

CREATE TABLE "pt_session_signatures" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"signature" text NOT NULL,
	"signed_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pt_session_signatures_encrypted" CHECK ("pt_session_signatures"."signature" LIKE 'v1.%')
);

CREATE TABLE "pt_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"group_id" uuid,
	"group_size" integer DEFAULT 1 NOT NULL,
	"tenant_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"coach_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"contract_id" uuid NOT NULL,
	"session_date" date NOT NULL,
	"start_time" time NOT NULL,
	"end_time" time NOT NULL,
	"status" varchar(20) DEFAULT 'BOOKED' NOT NULL,
	"booked_by" varchar(10) NOT NULL,
	"count_deducted" boolean DEFAULT false NOT NULL,
	"attended_at" timestamp with time zone,
	"attendance_corrected_at" timestamp with time zone,
	"attendance_method" varchar(10),
	"recognized_amount" numeric(12, 2),
	"attendance_correction_reason" varchar(500),
	"cancelled_at" timestamp with time zone,
	"cancel_reason" text,
	"cancelled_by_type" varchar(10),
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pt_sessions_group_valid" CHECK (("pt_sessions"."group_id" IS NULL AND "pt_sessions"."group_size" = 1)
    OR ("pt_sessions"."group_id" IS NOT NULL AND "pt_sessions"."group_size" BETWEEN 2 AND 4)),
	CONSTRAINT "pt_sessions_recognized_amount_attended" CHECK ("pt_sessions"."recognized_amount" IS NULL
    OR ("pt_sessions"."status" = 'COMPLETED' AND "pt_sessions"."recognized_amount" >= 0))
);

CREATE TABLE "push_subscriptions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now(),
	"updated_at" timestamp with time zone,
	"user_id" uuid,
	"member_id" uuid,
	"endpoint" text NOT NULL,
	"p256dh" text NOT NULL,
	"auth" text NOT NULL,
	"user_agent" text,
	"is_active" boolean DEFAULT true,
	"error_count" integer DEFAULT 0,
	"notify_booking_reminder" boolean DEFAULT true,
	"notify_class_cancelled" boolean DEFAULT true,
	"notify_contract_expiry" boolean DEFAULT true,
	"tenant_id" uuid
);

CREATE TABLE "revenue_targets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"month" date NOT NULL,
	"target_amount" numeric(12, 2) NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE "salary_records" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"employee_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"period" varchar(7) NOT NULL,
	"base_salary" numeric(12, 2) NOT NULL,
	"overtime_hours" numeric(6, 2) DEFAULT '0',
	"overtime_pay" numeric(12, 2) DEFAULT '0',
	"calculated_bonus" numeric(12, 2),
	"calculated_commission" numeric(12, 2),
	"commission_percent" numeric(5, 2),
	"commission_start_date" date,
	"manual_fields" text[],
	"commission_carry" numeric(12, 2) DEFAULT '0' NOT NULL,
	"commission" numeric(12, 2) DEFAULT '0',
	"bonus" numeric(12, 2) DEFAULT '0',
	"deductions" numeric(12, 2) DEFAULT '0',
	"net_salary" numeric(12, 2) NOT NULL,
	"hourly_rate" numeric(8, 2),
	"work_days" integer DEFAULT 0,
	"personal_leave_deduction" numeric(12, 2),
	"leave_days" jsonb,
	"notes" text,
	"status" varchar(20) DEFAULT 'PENDING',
	"approved_by" uuid,
	"approved_by_user_id" uuid,
	"paid_by" uuid,
	"paid_by_user_id" uuid,
	"approved_at" timestamp with time zone,
	"paid_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now(),
	"updated_at" timestamp with time zone,
	"tenant_id" uuid
);

CREATE TABLE "sessions" (
	"id" varchar(255) PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"ip_address" "inet",
	"user_agent" text,
	"created_at" timestamp with time zone DEFAULT now()
);

CREATE TABLE "shift_schedules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"status" varchar(20) DEFAULT 'published',
	"created_at" timestamp with time zone DEFAULT now(),
	"updated_at" timestamp with time zone,
	"branch_id" uuid NOT NULL,
	"name" varchar(100) NOT NULL,
	"start_time" time NOT NULL,
	"end_time" time NOT NULL,
	"break_start" time,
	"break_end" time,
	"grace_period_minutes" integer DEFAULT 15,
	"early_leave_minutes" integer DEFAULT 15,
	"overtime_start_after" time,
	"is_default" boolean DEFAULT false,
	"applicable_days" jsonb DEFAULT '["MONDAY","TUESDAY","WEDNESDAY","THURSDAY","FRIDAY"]'::jsonb,
	"tenant_id" uuid
);

CREATE TABLE "sms_logs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"member_id" uuid,
	"branch_id" uuid,
	"phone_number" varchar(20) NOT NULL,
	"notification_type" varchar(50) NOT NULL,
	"message_content" text NOT NULL,
	"character_count" integer,
	"segment_count" integer,
	"mitake_msgid" varchar(100),
	"mitake_statuscode" varchar(10),
	"delivery_status" varchar(20) DEFAULT 'pending',
	"sent_at" timestamp with time zone,
	"error_message" text,
	"total_cost" numeric(10, 2),
	"reference_type" varchar(50),
	"reference_id" uuid,
	"created_at" timestamp with time zone DEFAULT now(),
	"tenant_id" uuid
);

CREATE TABLE "subscriptions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now(),
	"updated_at" timestamp with time zone,
	"tenant_id" uuid NOT NULL,
	"plan_type" varchar(50) NOT NULL,
	"status" varchar(20) DEFAULT 'active' NOT NULL,
	"billing_cycle" varchar(20) DEFAULT 'monthly' NOT NULL,
	"current_period_start" date NOT NULL,
	"current_period_end" date NOT NULL,
	"monthly_price" numeric(10, 2),
	"yearly_price" numeric(10, 2),
	"metadata" jsonb DEFAULT '{}'::jsonb
);

CREATE TABLE "teaching_materials" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"type" varchar(20) NOT NULL,
	"category" varchar(50) NOT NULL,
	"name" varchar(255) NOT NULL,
	"description" text,
	"file_id" uuid,
	"video_url" varchar(500),
	"thumbnail_url" varchar(500),
	"muscle_groups" jsonb DEFAULT '[]'::jsonb,
	"equipment" jsonb DEFAULT '[]'::jsonb,
	"difficulty" varchar(20),
	"instructions" jsonb DEFAULT '[]'::jsonb,
	"tips" jsonb DEFAULT '[]'::jsonb,
	"common_mistakes" jsonb DEFAULT '[]'::jsonb,
	"is_active" boolean DEFAULT true,
	"is_public" boolean DEFAULT false NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now(),
	"updated_at" timestamp with time zone,
	"tenant_id" uuid
);

CREATE TABLE "tenants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"status" varchar(20) DEFAULT 'active',
	"created_at" timestamp with time zone DEFAULT now(),
	"updated_at" timestamp with time zone,
	"name" varchar(255) NOT NULL,
	"slug" varchar(100) NOT NULL,
	"email" varchar(255) NOT NULL,
	"phone" varchar(20),
	"plan_type" varchar(50) DEFAULT 'starter',
	"tenant_status" varchar(20) DEFAULT 'trial',
	"trial_ends_at" timestamp with time zone,
	"billing_cycle" varchar(20) DEFAULT 'monthly',
	"next_billing_date" date,
	"monthly_price" numeric(10, 2),
	"settings" jsonb DEFAULT '{}'::jsonb,
	"created_by" uuid,
	CONSTRAINT "tenants_slug_unique" UNIQUE("slug")
);

CREATE TABLE "usage_records" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now(),
	"tenant_id" uuid NOT NULL,
	"record_date" date DEFAULT CURRENT_DATE NOT NULL,
	"members_count" integer DEFAULT 0,
	"employees_count" integer DEFAULT 0,
	"branches_count" integer DEFAULT 0,
	"active_contracts_count" integer DEFAULT 0,
	"daily_revenue" numeric(12, 2) DEFAULT '0',
	"metadata" jsonb DEFAULT '{}'::jsonb
);

CREATE TABLE "users" (
	"token_version" integer DEFAULT 0 NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" varchar(255) NOT NULL,
	"password_hash" varchar(255),
	"failed_attempts" integer DEFAULT 0 NOT NULL,
	"locked_until" timestamp with time zone,
	"role" varchar(50) NOT NULL,
	"employee_id" uuid,
	"tenant_id" uuid,
	"is_active" boolean DEFAULT true,
	"email_verified" boolean DEFAULT false,
	"last_login_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now(),
	"updated_at" timestamp with time zone,
	CONSTRAINT "users_platform_detached" CHECK ("users"."role" <> 'super_admin' OR ("users"."tenant_id" IS NULL AND "users"."employee_id" IS NULL))
);

CREATE TABLE "workout_logs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"member_id" uuid NOT NULL,
	"date" date NOT NULL,
	"duration" integer,
	"calories" integer,
	"exercises" jsonb,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now()
);

ALTER TABLE "attendances" ADD CONSTRAINT "attendances_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "attendances" ADD CONSTRAINT "attendances_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "body_measurements" ADD CONSTRAINT "body_measurements_member_id_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_session_id_class_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."class_sessions"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_member_id_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_contract_id_contracts_id_fk" FOREIGN KEY ("contract_id") REFERENCES "public"."contracts"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_override_by_users_id_fk" FOREIGN KEY ("override_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "branch_notification_config" ADD CONSTRAINT "branch_notification_config_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "branch_notification_config" ADD CONSTRAINT "branch_notification_config_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "branches" ADD CONSTRAINT "branches_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_created_by_id_employees_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "check_ins" ADD CONSTRAINT "check_ins_member_id_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "check_ins" ADD CONSTRAINT "check_ins_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "check_ins" ADD CONSTRAINT "check_ins_contract_id_contracts_id_fk" FOREIGN KEY ("contract_id") REFERENCES "public"."contracts"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "check_ins" ADD CONSTRAINT "check_ins_processed_by_id_employees_id_fk" FOREIGN KEY ("processed_by_id") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "class_records" ADD CONSTRAINT "class_records_booking_id_bookings_id_fk" FOREIGN KEY ("booking_id") REFERENCES "public"."bookings"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "class_records" ADD CONSTRAINT "class_records_pt_session_id_pt_sessions_id_fk" FOREIGN KEY ("pt_session_id") REFERENCES "public"."pt_sessions"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "class_records" ADD CONSTRAINT "class_records_coach_id_employees_id_fk" FOREIGN KEY ("coach_id") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "class_reviews" ADD CONSTRAINT "class_reviews_member_id_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "class_reviews" ADD CONSTRAINT "class_reviews_class_id_classes_id_fk" FOREIGN KEY ("class_id") REFERENCES "public"."classes"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "class_reviews" ADD CONSTRAINT "class_reviews_session_id_class_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."class_sessions"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "class_reviews" ADD CONSTRAINT "class_reviews_booking_id_bookings_id_fk" FOREIGN KEY ("booking_id") REFERENCES "public"."bookings"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "class_reviews" ADD CONSTRAINT "class_reviews_coach_id_employees_id_fk" FOREIGN KEY ("coach_id") REFERENCES "public"."employees"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "class_reviews" ADD CONSTRAINT "class_reviews_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "class_schedules" ADD CONSTRAINT "class_schedules_class_id_classes_id_fk" FOREIGN KEY ("class_id") REFERENCES "public"."classes"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "class_schedules" ADD CONSTRAINT "class_schedules_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "class_schedules" ADD CONSTRAINT "class_schedules_instructor_id_employees_id_fk" FOREIGN KEY ("instructor_id") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "class_sessions" ADD CONSTRAINT "class_sessions_schedule_id_class_schedules_id_fk" FOREIGN KEY ("schedule_id") REFERENCES "public"."class_schedules"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "class_sessions" ADD CONSTRAINT "class_sessions_class_id_classes_id_fk" FOREIGN KEY ("class_id") REFERENCES "public"."classes"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "class_sessions" ADD CONSTRAINT "class_sessions_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "class_sessions" ADD CONSTRAINT "class_sessions_instructor_id_employees_id_fk" FOREIGN KEY ("instructor_id") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "classes" ADD CONSTRAINT "classes_instructor_id_employees_id_fk" FOREIGN KEY ("instructor_id") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "classes" ADD CONSTRAINT "classes_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "coach_availability" ADD CONSTRAINT "coach_availability_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "coach_availability" ADD CONSTRAINT "coach_availability_coach_id_employees_id_fk" FOREIGN KEY ("coach_id") REFERENCES "public"."employees"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "coach_availability" ADD CONSTRAINT "coach_availability_teaching_branch_id_branches_id_fk" FOREIGN KEY ("teaching_branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "coach_member_assignments" ADD CONSTRAINT "coach_member_assignments_coach_id_employees_id_fk" FOREIGN KEY ("coach_id") REFERENCES "public"."employees"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "coach_member_assignments" ADD CONSTRAINT "coach_member_assignments_member_id_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "coach_member_assignments" ADD CONSTRAINT "coach_member_assignments_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "coach_notes" ADD CONSTRAINT "coach_notes_coach_id_employees_id_fk" FOREIGN KEY ("coach_id") REFERENCES "public"."employees"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "coach_notes" ADD CONSTRAINT "coach_notes_member_id_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "coach_notes" ADD CONSTRAINT "coach_notes_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "coach_time_off" ADD CONSTRAINT "coach_time_off_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "coach_time_off" ADD CONSTRAINT "coach_time_off_coach_id_employees_id_fk" FOREIGN KEY ("coach_id") REFERENCES "public"."employees"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "contract_logs" ADD CONSTRAINT "contract_logs_contract_id_contracts_id_fk" FOREIGN KEY ("contract_id") REFERENCES "public"."contracts"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "contract_logs" ADD CONSTRAINT "contract_logs_created_by_employee_employees_id_fk" FOREIGN KEY ("created_by_employee") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "contract_logs" ADD CONSTRAINT "contract_logs_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "contract_logs" ADD CONSTRAINT "contract_logs_original_member_id_members_id_fk" FOREIGN KEY ("original_member_id") REFERENCES "public"."members"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "contract_logs" ADD CONSTRAINT "contract_logs_target_member_id_members_id_fk" FOREIGN KEY ("target_member_id") REFERENCES "public"."members"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "contract_logs" ADD CONSTRAINT "contract_logs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "contract_receivables" ADD CONSTRAINT "contract_receivables_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "contract_receivables" ADD CONSTRAINT "contract_receivables_contract_id_contracts_id_fk" FOREIGN KEY ("contract_id") REFERENCES "public"."contracts"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "contract_receivables" ADD CONSTRAINT "contract_receivables_written_off_by_employees_id_fk" FOREIGN KEY ("written_off_by") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "contract_templates" ADD CONSTRAINT "contract_templates_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "contract_templates" ADD CONSTRAINT "contract_templates_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "contracts" ADD CONSTRAINT "contracts_template_id_contract_templates_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."contract_templates"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "contracts" ADD CONSTRAINT "contracts_member_id_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "contracts" ADD CONSTRAINT "contracts_plan_id_membership_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."membership_plans"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "contracts" ADD CONSTRAINT "contracts_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "contracts" ADD CONSTRAINT "contracts_sales_person_id_employees_id_fk" FOREIGN KEY ("sales_person_id") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "contracts" ADD CONSTRAINT "contracts_transferred_from_contract_id_contracts_id_fk" FOREIGN KEY ("transferred_from_contract_id") REFERENCES "public"."contracts"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "contracts" ADD CONSTRAINT "contracts_created_by_employees_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "coupon_usages" ADD CONSTRAINT "coupon_usages_coupon_id_coupons_id_fk" FOREIGN KEY ("coupon_id") REFERENCES "public"."coupons"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "coupon_usages" ADD CONSTRAINT "coupon_usages_member_id_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "coupon_usages" ADD CONSTRAINT "coupon_usages_contract_id_contracts_id_fk" FOREIGN KEY ("contract_id") REFERENCES "public"."contracts"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "coupons" ADD CONSTRAINT "coupons_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "coupons" ADD CONSTRAINT "coupons_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "coupons" ADD CONSTRAINT "coupons_campaign_id_campaigns_id_fk" FOREIGN KEY ("campaign_id") REFERENCES "public"."campaigns"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "employee_branches" ADD CONSTRAINT "employee_branches_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "employee_branches" ADD CONSTRAINT "employee_branches_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "employee_branches" ADD CONSTRAINT "employee_branches_other_branch_id_branches_id_fk" FOREIGN KEY ("other_branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "employee_shifts" ADD CONSTRAINT "employee_shifts_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "employee_shifts" ADD CONSTRAINT "employee_shifts_shift_schedule_id_shift_schedules_id_fk" FOREIGN KEY ("shift_schedule_id") REFERENCES "public"."shift_schedules"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "employee_shifts" ADD CONSTRAINT "employee_shifts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "employees" ADD CONSTRAINT "employees_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "employees" ADD CONSTRAINT "employees_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "employees" ADD CONSTRAINT "employees_job_title_id_job_titles_id_fk" FOREIGN KEY ("job_title_id") REFERENCES "public"."job_titles"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "files" ADD CONSTRAINT "files_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "files" ADD CONSTRAINT "files_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "files" ADD CONSTRAINT "files_uploaded_by_users_id_fk" FOREIGN KEY ("uploaded_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_subscription_id_subscriptions_id_fk" FOREIGN KEY ("subscription_id") REFERENCES "public"."subscriptions"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "issue_reports" ADD CONSTRAINT "issue_reports_member_id_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "issue_reports" ADD CONSTRAINT "issue_reports_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "issue_reports" ADD CONSTRAINT "issue_reports_assigned_to_employees_id_fk" FOREIGN KEY ("assigned_to") REFERENCES "public"."employees"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "issue_status_logs" ADD CONSTRAINT "issue_status_logs_issue_id_issue_reports_id_fk" FOREIGN KEY ("issue_id") REFERENCES "public"."issue_reports"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "issue_status_logs" ADD CONSTRAINT "issue_status_logs_changed_by_employees_id_fk" FOREIGN KEY ("changed_by") REFERENCES "public"."employees"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "job_titles" ADD CONSTRAINT "job_titles_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "kpi_templates" ADD CONSTRAINT "kpi_templates_job_title_id_job_titles_id_fk" FOREIGN KEY ("job_title_id") REFERENCES "public"."job_titles"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "kpi_templates" ADD CONSTRAINT "kpi_templates_created_by_employees_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "kpi_templates" ADD CONSTRAINT "kpi_templates_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "lead_activities" ADD CONSTRAINT "lead_activities_lead_id_leads_id_fk" FOREIGN KEY ("lead_id") REFERENCES "public"."leads"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "lead_activities" ADD CONSTRAINT "lead_activities_created_by_employees_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "lead_activities" ADD CONSTRAINT "lead_activities_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "leads" ADD CONSTRAINT "leads_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "leads" ADD CONSTRAINT "leads_assigned_to_id_employees_id_fk" FOREIGN KEY ("assigned_to_id") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "leads" ADD CONSTRAINT "leads_converted_member_id_members_id_fk" FOREIGN KEY ("converted_member_id") REFERENCES "public"."members"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "leads" ADD CONSTRAINT "leads_campaign_id_campaigns_id_fk" FOREIGN KEY ("campaign_id") REFERENCES "public"."campaigns"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "leads" ADD CONSTRAINT "leads_member_id_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "leave_approval_logs" ADD CONSTRAINT "leave_approval_logs_action_by_employees_id_fk" FOREIGN KEY ("action_by") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "leave_approval_logs" ADD CONSTRAINT "leave_approval_logs_leave_request_id_leave_requests_id_fk" FOREIGN KEY ("leave_request_id") REFERENCES "public"."leave_requests"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "leave_balances" ADD CONSTRAINT "leave_balances_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "leave_requests" ADD CONSTRAINT "leave_requests_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "leave_requests" ADD CONSTRAINT "leave_requests_approver_id_employees_id_fk" FOREIGN KEY ("approver_id") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_created_by_employees_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "legacy_contract_documents" ADD CONSTRAINT "legacy_contract_documents_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "legacy_contract_documents" ADD CONSTRAINT "legacy_contract_documents_member_id_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "legacy_contract_documents" ADD CONSTRAINT "legacy_contract_documents_contract_id_contracts_id_fk" FOREIGN KEY ("contract_id") REFERENCES "public"."contracts"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "legacy_contract_documents" ADD CONSTRAINT "legacy_contract_documents_coach_employee_id_employees_id_fk" FOREIGN KEY ("coach_employee_id") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "legacy_records" ADD CONSTRAINT "legacy_records_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "lesson_plans" ADD CONSTRAINT "lesson_plans_coach_id_employees_id_fk" FOREIGN KEY ("coach_id") REFERENCES "public"."employees"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "lesson_plans" ADD CONSTRAINT "lesson_plans_session_id_class_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."class_sessions"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "lesson_plans" ADD CONSTRAINT "lesson_plans_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "login_failures" ADD CONSTRAINT "login_failures_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "login_failures" ADD CONSTRAINT "login_failures_member_credential_id_member_credentials_id_fk" FOREIGN KEY ("member_credential_id") REFERENCES "public"."member_credentials"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "makeup_approval_logs" ADD CONSTRAINT "makeup_approval_logs_action_by_employees_id_fk" FOREIGN KEY ("action_by") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "makeup_approval_logs" ADD CONSTRAINT "makeup_approval_logs_makeup_request_id_makeup_requests_id_fk" FOREIGN KEY ("makeup_request_id") REFERENCES "public"."makeup_requests"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "makeup_requests" ADD CONSTRAINT "makeup_requests_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "makeup_requests" ADD CONSTRAINT "makeup_requests_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "makeup_requests" ADD CONSTRAINT "makeup_requests_approver_id_employees_id_fk" FOREIGN KEY ("approver_id") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "member_branches" ADD CONSTRAINT "member_branches_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "member_branches" ADD CONSTRAINT "member_branches_member_id_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "member_branches" ADD CONSTRAINT "member_branches_other_branch_id_branches_id_fk" FOREIGN KEY ("other_branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "member_credentials" ADD CONSTRAINT "member_credentials_member_id_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "member_goals" ADD CONSTRAINT "member_goals_member_id_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "member_social_accounts" ADD CONSTRAINT "member_social_accounts_member_id_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "member_weekly_targets" ADD CONSTRAINT "member_weekly_targets_member_id_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "members" ADD CONSTRAINT "members_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "members" ADD CONSTRAINT "members_sales_person_id_employees_id_fk" FOREIGN KEY ("sales_person_id") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "membership_plans" ADD CONSTRAINT "membership_plans_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "membership_plans" ADD CONSTRAINT "membership_plans_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_target_user_id_users_id_fk" FOREIGN KEY ("target_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_target_member_id_members_id_fk" FOREIGN KEY ("target_member_id") REFERENCES "public"."members"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_target_employee_id_employees_id_fk" FOREIGN KEY ("target_employee_id") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "payments" ADD CONSTRAINT "payments_contract_id_contracts_id_fk" FOREIGN KEY ("contract_id") REFERENCES "public"."contracts"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "payments" ADD CONSTRAINT "payments_member_id_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "payments" ADD CONSTRAINT "payments_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "payments" ADD CONSTRAINT "payments_created_by_employees_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "performance_reviews" ADD CONSTRAINT "performance_reviews_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "performance_reviews" ADD CONSTRAINT "performance_reviews_reviewer_id_employees_id_fk" FOREIGN KEY ("reviewer_id") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "performance_reviews" ADD CONSTRAINT "performance_reviews_approved_by_employees_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "performance_reviews" ADD CONSTRAINT "performance_reviews_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "promotion_records" ADD CONSTRAINT "promotion_records_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "promotion_records" ADD CONSTRAINT "promotion_records_from_job_title_id_job_titles_id_fk" FOREIGN KEY ("from_job_title_id") REFERENCES "public"."job_titles"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "promotion_records" ADD CONSTRAINT "promotion_records_to_job_title_id_job_titles_id_fk" FOREIGN KEY ("to_job_title_id") REFERENCES "public"."job_titles"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "promotion_records" ADD CONSTRAINT "promotion_records_from_branch_id_branches_id_fk" FOREIGN KEY ("from_branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "promotion_records" ADD CONSTRAINT "promotion_records_to_branch_id_branches_id_fk" FOREIGN KEY ("to_branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "promotion_records" ADD CONSTRAINT "promotion_records_created_by_employees_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "promotion_records" ADD CONSTRAINT "promotion_records_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "pt_session_signatures" ADD CONSTRAINT "pt_session_signatures_id_pt_sessions_id_fk" FOREIGN KEY ("id") REFERENCES "public"."pt_sessions"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "pt_session_signatures" ADD CONSTRAINT "pt_session_signatures_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "pt_sessions" ADD CONSTRAINT "pt_sessions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "pt_sessions" ADD CONSTRAINT "pt_sessions_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "pt_sessions" ADD CONSTRAINT "pt_sessions_coach_id_employees_id_fk" FOREIGN KEY ("coach_id") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "pt_sessions" ADD CONSTRAINT "pt_sessions_member_id_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "pt_sessions" ADD CONSTRAINT "pt_sessions_contract_id_contracts_id_fk" FOREIGN KEY ("contract_id") REFERENCES "public"."contracts"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "push_subscriptions" ADD CONSTRAINT "push_subscriptions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "push_subscriptions" ADD CONSTRAINT "push_subscriptions_member_id_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "push_subscriptions" ADD CONSTRAINT "push_subscriptions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "revenue_targets" ADD CONSTRAINT "revenue_targets_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "revenue_targets" ADD CONSTRAINT "revenue_targets_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "revenue_targets" ADD CONSTRAINT "revenue_targets_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "salary_records" ADD CONSTRAINT "salary_records_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "salary_records" ADD CONSTRAINT "salary_records_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "salary_records" ADD CONSTRAINT "salary_records_approved_by_employees_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "salary_records" ADD CONSTRAINT "salary_records_approved_by_user_id_users_id_fk" FOREIGN KEY ("approved_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "salary_records" ADD CONSTRAINT "salary_records_paid_by_employees_id_fk" FOREIGN KEY ("paid_by") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "salary_records" ADD CONSTRAINT "salary_records_paid_by_user_id_users_id_fk" FOREIGN KEY ("paid_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "salary_records" ADD CONSTRAINT "salary_records_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "shift_schedules" ADD CONSTRAINT "shift_schedules_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "shift_schedules" ADD CONSTRAINT "shift_schedules_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "sms_logs" ADD CONSTRAINT "sms_logs_member_id_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "sms_logs" ADD CONSTRAINT "sms_logs_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "sms_logs" ADD CONSTRAINT "sms_logs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "teaching_materials" ADD CONSTRAINT "teaching_materials_file_id_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."files"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "teaching_materials" ADD CONSTRAINT "teaching_materials_created_by_employees_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."employees"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "teaching_materials" ADD CONSTRAINT "teaching_materials_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "usage_records" ADD CONSTRAINT "usage_records_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "workout_logs" ADD CONSTRAINT "workout_logs_member_id_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE cascade ON UPDATE no action;
CREATE INDEX "idx_app_spent_refresh_tokens_expiry" ON "app_spent_refresh_tokens" USING btree ("expires_at");
CREATE INDEX "idx_attendances_employee" ON "attendances" USING btree ("employee_id");
CREATE INDEX "idx_audit_logs_tenant" ON "audit_logs" USING btree ("tenant_id");
CREATE INDEX "idx_audit_logs_tenant_date" ON "audit_logs" USING btree ("tenant_id","created_at" DESC NULLS LAST);
CREATE INDEX "idx_audit_logs_resource" ON "audit_logs" USING btree ("resource_type","resource_id");
CREATE INDEX "idx_audit_logs_operation" ON "audit_logs" USING btree ("operation_id");
CREATE INDEX "idx_audit_logs_reverts_operation" ON "audit_logs" USING btree ("reverts_operation_id");
CREATE INDEX "idx_audit_logs_user" ON "audit_logs" USING btree ("user_id");
CREATE INDEX "idx_audit_logs_action" ON "audit_logs" USING btree ("action");
CREATE INDEX "idx_audit_logs_date" ON "audit_logs" USING btree ("created_at");
CREATE INDEX "idx_body_measurements_member" ON "body_measurements" USING btree ("member_id");
CREATE INDEX "idx_body_measurements_date" ON "body_measurements" USING btree ("date");
CREATE INDEX "idx_bookings_contract_status" ON "bookings" USING btree ("contract_id","booking_status");
CREATE INDEX "idx_bookings_member" ON "bookings" USING btree ("member_id","booking_status");
CREATE INDEX "idx_bookings_session" ON "bookings" USING btree ("session_id","booking_status");
CREATE UNIQUE INDEX "uq_member_session" ON "bookings" USING btree ("session_id","member_id");
CREATE UNIQUE INDEX "uq_branch_notification_config_branch" ON "branch_notification_config" USING btree ("branch_id");
CREATE INDEX "idx_branch_notification_config_tenant" ON "branch_notification_config" USING btree ("tenant_id");
CREATE INDEX "idx_branches_tenant_id" ON "branches" USING btree ("tenant_id");
CREATE INDEX "idx_branches_tenant_status" ON "branches" USING btree ("tenant_id","status");
CREATE INDEX "idx_campaigns_tenant" ON "campaigns" USING btree ("tenant_id");
CREATE INDEX "idx_campaigns_dates" ON "campaigns" USING btree ("start_date","end_date");
CREATE INDEX "idx_check_ins_member_branch_time" ON "check_ins" USING btree ("member_id","branch_id","check_in_time");
CREATE INDEX "idx_check_ins_member_time" ON "check_ins" USING btree ("member_id","check_in_time");
CREATE INDEX "idx_check_ins_branch_id" ON "check_ins" USING btree ("branch_id");
CREATE INDEX "idx_check_ins_time" ON "check_ins" USING btree ("check_in_time");
CREATE INDEX "idx_check_ins_branch_time" ON "check_ins" USING btree ("branch_id","check_in_time");
CREATE INDEX "idx_class_records_booking" ON "class_records" USING btree ("booking_id");
CREATE INDEX "idx_class_records_coach" ON "class_records" USING btree ("coach_id");
CREATE UNIQUE INDEX "uq_class_record_booking" ON "class_records" USING btree ("booking_id");
CREATE UNIQUE INDEX "uq_class_record_pt_session" ON "class_records" USING btree ("pt_session_id");
CREATE INDEX "idx_class_reviews_member" ON "class_reviews" USING btree ("member_id");
CREATE INDEX "idx_class_reviews_class" ON "class_reviews" USING btree ("class_id");
CREATE INDEX "idx_class_reviews_session" ON "class_reviews" USING btree ("session_id");
CREATE UNIQUE INDEX "uq_class_review_booking" ON "class_reviews" USING btree ("booking_id");
CREATE INDEX "idx_schedules_class" ON "class_schedules" USING btree ("class_id");
CREATE UNIQUE INDEX "uq_schedule" ON "class_schedules" USING btree ("class_id","branch_id","day_of_week","start_time");
CREATE INDEX "idx_sessions_date" ON "class_sessions" USING btree ("branch_id","session_date","start_time");
CREATE INDEX "idx_sessions_scheduled" ON "class_sessions" USING btree ("session_date") WHERE "class_sessions"."session_status" = 'SCHEDULED';
CREATE UNIQUE INDEX "uq_session" ON "class_sessions" USING btree ("class_id","branch_id","session_date","start_time");
CREATE INDEX "idx_classes_branch" ON "classes" USING btree ("branch_id");
CREATE INDEX "idx_classes_category" ON "classes" USING btree ("category","is_active");
CREATE UNIQUE INDEX "uq_coach_availability_start" ON "coach_availability" USING btree ("coach_id","day_of_week","start_time");
CREATE INDEX "idx_coach_member_assignments_coach" ON "coach_member_assignments" USING btree ("coach_id");
CREATE INDEX "idx_coach_member_assignments_member" ON "coach_member_assignments" USING btree ("member_id");
CREATE UNIQUE INDEX "uq_coach_member_assignment" ON "coach_member_assignments" USING btree ("coach_id","member_id");
CREATE INDEX "idx_coach_notes_coach" ON "coach_notes" USING btree ("coach_id");
CREATE INDEX "idx_coach_notes_member" ON "coach_notes" USING btree ("member_id");
CREATE INDEX "idx_coach_notes_type" ON "coach_notes" USING btree ("note_type");
CREATE UNIQUE INDEX "uq_coach_time_off_date" ON "coach_time_off" USING btree ("coach_id","off_date");
CREATE INDEX "idx_contract_logs_contract" ON "contract_logs" USING btree ("contract_id");
CREATE INDEX "idx_contract_receivables_contract_due" ON "contract_receivables" USING btree ("contract_id","due_date");
CREATE UNIQUE INDEX "uq_contract_templates_active" ON "contract_templates" USING btree ("tenant_id","plan_type") WHERE is_active;
CREATE UNIQUE INDEX "uq_contract_templates_version" ON "contract_templates" USING btree ("tenant_id","plan_type","version");
CREATE INDEX "idx_contracts_contractno_trgm" ON "contracts" USING gin ("contract_no" gin_trgm_ops);
CREATE INDEX "idx_contracts_status_end" ON "contracts" USING btree ("status","end_date");
CREATE INDEX "idx_contracts_member_status_end" ON "contracts" USING btree ("member_id","status","end_date");
CREATE INDEX "idx_contracts_member" ON "contracts" USING btree ("member_id");
CREATE INDEX "idx_contracts_branch" ON "contracts" USING btree ("branch_id");
CREATE INDEX "idx_contracts_status" ON "contracts" USING btree ("status");
CREATE INDEX "idx_contracts_tenant" ON "contracts" USING btree ("tenant_id");
CREATE INDEX "idx_contracts_branch_status" ON "contracts" USING btree ("branch_id","status");
CREATE INDEX "idx_contracts_end_date" ON "contracts" USING btree ("end_date");
CREATE INDEX "idx_coupon_usages_coupon" ON "coupon_usages" USING btree ("coupon_id");
CREATE INDEX "idx_coupon_usages_member" ON "coupon_usages" USING btree ("member_id");
CREATE INDEX "idx_coupons_tenant" ON "coupons" USING btree ("tenant_id");
CREATE INDEX "idx_coupons_code" ON "coupons" USING btree ("code");
CREATE UNIQUE INDEX "uq_coupons_code_tenant" ON "coupons" USING btree ("code","tenant_id");
CREATE UNIQUE INDEX "uq_employee_branches" ON "employee_branches" USING btree ("employee_id","other_branch_id");
CREATE INDEX "idx_employee_branches_branch" ON "employee_branches" USING btree ("other_branch_id");
CREATE INDEX "idx_employee_shifts_employee" ON "employee_shifts" USING btree ("employee_id");
CREATE INDEX "idx_employee_shifts_shift" ON "employee_shifts" USING btree ("shift_schedule_id");
CREATE INDEX "idx_employee_shifts_effective" ON "employee_shifts" USING btree ("effective_date");
CREATE INDEX "idx_employee_shifts_tenant" ON "employee_shifts" USING btree ("tenant_id");
CREATE UNIQUE INDEX "employees_tenant_code" ON "employees" USING btree ("tenant_id","employee_code");
CREATE INDEX "idx_employees_branch" ON "employees" USING btree ("branch_id");
CREATE INDEX "idx_employees_tenant" ON "employees" USING btree ("tenant_id");
CREATE INDEX "idx_files_tenant" ON "files" USING btree ("tenant_id");
CREATE INDEX "idx_files_folder" ON "files" USING btree ("folder");
CREATE INDEX "idx_idempotency_requests_created_at" ON "idempotency_requests" USING btree ("created_at");
CREATE INDEX "idx_invoices_tenant" ON "invoices" USING btree ("tenant_id");
CREATE INDEX "idx_invoices_status" ON "invoices" USING btree ("status");
CREATE INDEX "idx_issue_reports_member" ON "issue_reports" USING btree ("member_id");
CREATE INDEX "idx_issue_reports_branch" ON "issue_reports" USING btree ("branch_id");
CREATE INDEX "idx_issue_reports_status" ON "issue_reports" USING btree ("status");
CREATE INDEX "idx_issue_status_logs_issue" ON "issue_status_logs" USING btree ("issue_id","created_at");
CREATE INDEX "idx_job_titles_tenant" ON "job_titles" USING btree ("tenant_id");
CREATE INDEX "idx_kpi_templates_job_title" ON "kpi_templates" USING btree ("job_title_id");
CREATE INDEX "idx_kpi_templates_review_type" ON "kpi_templates" USING btree ("review_type");
CREATE INDEX "idx_kpi_templates_active" ON "kpi_templates" USING btree ("is_active");
CREATE INDEX "idx_lead_activities_lead" ON "lead_activities" USING btree ("lead_id");
CREATE INDEX "idx_lead_activities_type" ON "lead_activities" USING btree ("activity_type");
CREATE INDEX "idx_leads_campaign" ON "leads" USING btree ("campaign_id");
CREATE INDEX "idx_leads_member" ON "leads" USING btree ("member_id");
CREATE INDEX "idx_leads_branch" ON "leads" USING btree ("branch_id");
CREATE INDEX "idx_leads_status" ON "leads" USING btree ("lead_status");
CREATE INDEX "idx_leads_assigned" ON "leads" USING btree ("assigned_to_id");
CREATE UNIQUE INDEX "leave_balances_employee_year_type" ON "leave_balances" USING btree ("employee_id","year","leave_type");
CREATE INDEX "idx_leave_requests_employee" ON "leave_requests" USING btree ("employee_id");
CREATE INDEX "idx_ledger_entries_branch_date" ON "ledger_entries" USING btree ("branch_id","entry_date");
CREATE INDEX "idx_legacy_contracts_member" ON "legacy_contract_documents" USING btree ("member_id","signed_at");
CREATE UNIQUE INDEX "uq_legacy_records_source" ON "legacy_records" USING btree ("tenant_id","source_system","source_table","source_key");
CREATE INDEX "idx_legacy_records_target" ON "legacy_records" USING btree ("target_table","target_id");
CREATE INDEX "idx_lesson_plans_coach" ON "lesson_plans" USING btree ("coach_id");
CREATE INDEX "idx_lesson_plans_session" ON "lesson_plans" USING btree ("session_id");
CREATE INDEX "idx_lesson_plans_template" ON "lesson_plans" USING btree ("is_template","template_category");
CREATE INDEX "login_failures_expiry" ON "login_failures" USING btree ("expires_at");
CREATE UNIQUE INDEX "uq_member_branches" ON "member_branches" USING btree ("member_id","other_branch_id");
CREATE INDEX "idx_member_credentials_member" ON "member_credentials" USING btree ("member_id");
CREATE INDEX "idx_member_goals_member" ON "member_goals" USING btree ("member_id");
CREATE INDEX "idx_member_goals_status" ON "member_goals" USING btree ("status");
CREATE INDEX "idx_member_oauth_states_expiry" ON "member_oauth_states" USING btree ("expires_at");
CREATE INDEX "idx_member_revoked_sessions_expiry" ON "member_revoked_sessions" USING btree ("expires_at");
CREATE INDEX "idx_member_social_member" ON "member_social_accounts" USING btree ("member_id");
CREATE UNIQUE INDEX "uq_member_social_provider" ON "member_social_accounts" USING btree ("provider","provider_user_id");
CREATE UNIQUE INDEX "uq_member_weekly_targets_member" ON "member_weekly_targets" USING btree ("member_id");
CREATE INDEX "idx_members_fullname_trgm" ON "members" USING gin ("full_name" gin_trgm_ops);
CREATE INDEX "idx_members_membercode_trgm" ON "members" USING gin ("member_code" gin_trgm_ops);
CREATE UNIQUE INDEX "members_tenant_normalized_phone_uidx" ON "members" USING btree ("tenant_id","normalized_phone");
CREATE INDEX "idx_members_phone_trgm" ON "members" USING gin ("phone" gin_trgm_ops);
CREATE INDEX "idx_members_email_trgm" ON "members" USING gin ("email" gin_trgm_ops);
CREATE INDEX "idx_members_branch" ON "members" USING btree ("branch_id");
CREATE INDEX "idx_members_status" ON "members" USING btree ("status");
CREATE INDEX "idx_members_tenant" ON "members" USING btree ("tenant_id");
CREATE INDEX "idx_membership_plans_tenant" ON "membership_plans" USING btree ("tenant_id");
CREATE INDEX "idx_membership_plans_branch" ON "membership_plans" USING btree ("branch_id");
CREATE INDEX "idx_notifications_branch" ON "notifications" USING btree ("branch_id");
CREATE INDEX "idx_notifications_target_employee" ON "notifications" USING btree ("target_employee_id");
CREATE INDEX "idx_notifications_tenant" ON "notifications" USING btree ("tenant_id");
CREATE INDEX "idx_notifications_recipient" ON "notifications" USING btree ("recipient_type","recipient_id");
CREATE INDEX "idx_notifications_target_member" ON "notifications" USING btree ("target_member_id","created_at");
CREATE INDEX "idx_notifications_reference" ON "notifications" USING btree ("reference_id");
CREATE INDEX "idx_notifications_pending" ON "notifications" USING btree ("tenant_id") WHERE "notifications"."status" = 'pending';
CREATE INDEX "idx_payments_commission" ON "payments" USING btree ("commission_employee_id","commission_period");
CREATE INDEX "idx_payments_contract" ON "payments" USING btree ("contract_id");
CREATE INDEX "idx_payments_branch" ON "payments" USING btree ("branch_id");
CREATE INDEX "idx_payments_member" ON "payments" USING btree ("member_id");
CREATE INDEX "idx_payments_branch_date" ON "payments" USING btree ("branch_id","payment_date");
CREATE INDEX "idx_payments_date_type" ON "payments" USING btree ("payment_date","type");
CREATE INDEX "idx_performance_reviews_employee" ON "performance_reviews" USING btree ("employee_id");
CREATE INDEX "idx_performance_reviews_reviewer" ON "performance_reviews" USING btree ("reviewer_id");
CREATE INDEX "idx_performance_reviews_period" ON "performance_reviews" USING btree ("review_period");
CREATE INDEX "idx_performance_reviews_status" ON "performance_reviews" USING btree ("status");
CREATE INDEX "idx_performance_reviews_type" ON "performance_reviews" USING btree ("review_type");
CREATE INDEX "idx_promotion_records_employee" ON "promotion_records" USING btree ("employee_id");
CREATE INDEX "idx_promotion_records_type" ON "promotion_records" USING btree ("type");
CREATE INDEX "idx_promotion_records_effective_date" ON "promotion_records" USING btree ("effective_date");
CREATE INDEX "idx_pt_sessions_coach_date" ON "pt_sessions" USING btree ("coach_id","session_date");
CREATE INDEX "idx_pt_sessions_member_date" ON "pt_sessions" USING btree ("member_id","session_date");
CREATE INDEX "idx_pt_sessions_contract" ON "pt_sessions" USING btree ("contract_id");
CREATE UNIQUE INDEX "uq_pt_sessions_booked_start" ON "pt_sessions" USING btree ("coach_id","session_date","start_time") WHERE "pt_sessions"."status" = 'BOOKED' AND "pt_sessions"."group_id" IS NULL;
CREATE UNIQUE INDEX "uq_pt_sessions_group_member" ON "pt_sessions" USING btree ("group_id","member_id") WHERE "pt_sessions"."group_id" IS NOT NULL AND "pt_sessions"."status" <> 'CANCELLED';
CREATE INDEX "idx_push_subscriptions_member" ON "push_subscriptions" USING btree ("member_id");
CREATE INDEX "idx_push_subscriptions_user" ON "push_subscriptions" USING btree ("user_id");
CREATE UNIQUE INDEX "uq_revenue_targets_tenant_branch_month" ON "revenue_targets" USING btree ("tenant_id","branch_id","month");
CREATE INDEX "idx_salary_records_employee" ON "salary_records" USING btree ("employee_id");
CREATE INDEX "idx_salary_records_branch" ON "salary_records" USING btree ("branch_id");
CREATE INDEX "idx_salary_records_period" ON "salary_records" USING btree ("period");
CREATE INDEX "idx_salary_records_status" ON "salary_records" USING btree ("status");
CREATE UNIQUE INDEX "uq_salary_records_employee_period" ON "salary_records" USING btree ("employee_id","period");
CREATE INDEX "idx_shift_schedules_branch" ON "shift_schedules" USING btree ("branch_id");
CREATE INDEX "idx_shift_schedules_status" ON "shift_schedules" USING btree ("status");
CREATE INDEX "idx_shift_schedules_tenant" ON "shift_schedules" USING btree ("tenant_id");
CREATE INDEX "idx_sms_logs_member" ON "sms_logs" USING btree ("member_id");
CREATE INDEX "idx_sms_logs_branch" ON "sms_logs" USING btree ("branch_id");
CREATE INDEX "idx_sms_logs_phone" ON "sms_logs" USING btree ("phone_number");
CREATE INDEX "idx_sms_logs_notification_type" ON "sms_logs" USING btree ("notification_type");
CREATE INDEX "idx_sms_logs_sent_at" ON "sms_logs" USING btree ("sent_at");
CREATE INDEX "idx_sms_logs_reference" ON "sms_logs" USING btree ("reference_type","reference_id");
CREATE INDEX "idx_subscriptions_status_period_end" ON "subscriptions" USING btree ("status","current_period_end");
CREATE INDEX "idx_subscriptions_tenant" ON "subscriptions" USING btree ("tenant_id");
CREATE INDEX "idx_subscriptions_status" ON "subscriptions" USING btree ("status");
CREATE INDEX "idx_teaching_materials_type" ON "teaching_materials" USING btree ("type");
CREATE INDEX "idx_teaching_materials_category" ON "teaching_materials" USING btree ("category");
CREATE INDEX "idx_teaching_materials_tenant" ON "teaching_materials" USING btree ("tenant_id");
CREATE INDEX "idx_tenants_status" ON "tenants" USING btree ("status");
CREATE INDEX "idx_tenants_tenant_status" ON "tenants" USING btree ("tenant_status");
CREATE INDEX "idx_tenants_slug" ON "tenants" USING btree ("slug");
CREATE INDEX "idx_tenants_plan_type" ON "tenants" USING btree ("plan_type");
CREATE INDEX "idx_usage_records_tenant" ON "usage_records" USING btree ("tenant_id");
CREATE UNIQUE INDEX "uq_usage_tenant_date" ON "usage_records" USING btree ("tenant_id","record_date");
CREATE UNIQUE INDEX "users_tenant_email" ON "users" USING btree ("tenant_id","email");
CREATE UNIQUE INDEX "users_platform_email" ON "users" USING btree ("email") WHERE "users"."tenant_id" is null;
CREATE INDEX "idx_workout_logs_member" ON "workout_logs" USING btree ("member_id");
CREATE INDEX "idx_workout_logs_date" ON "workout_logs" USING btree ("date");
