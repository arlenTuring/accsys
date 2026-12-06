CREATE TABLE "employee_access_roles" (
	"employee_id" uuid NOT NULL,
	"role_code" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "employee_access_roles_pkey" PRIMARY KEY("employee_id","role_code")
);
--> statement-breakpoint
CREATE TABLE "seal_edition_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"edition_id" uuid NOT NULL,
	"recipient_employee_id" uuid,
	"recipient_name" text NOT NULL,
	"recipient_email" text DEFAULT '' NOT NULL,
	"recipient_kind" text DEFAULT 'applicant' NOT NULL,
	"delivered_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "seal_edition_deliveries_kind_check" CHECK ("seal_edition_deliveries"."recipient_kind" in ('applicant', 'colleague', 'external'))
);
--> statement-breakpoint
CREATE TABLE "seal_fulfillment_tasks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"form_type" text NOT NULL,
	"form_id" uuid NOT NULL,
	"case_number" text NOT NULL,
	"form_title" text NOT NULL,
	"applicant_employee_id" uuid NOT NULL,
	"assigned_employee_id" uuid,
	"status" text DEFAULT 'pending_stamp' NOT NULL,
	"ai_preplaced_at" timestamp with time zone,
	"latest_edition_number" integer DEFAULT 0 NOT NULL,
	"last_stamped_at" timestamp with time zone,
	"last_stamped_by_employee_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "seal_fulfillment_tasks_form_key" UNIQUE("form_type","form_id"),
	CONSTRAINT "seal_fulfillment_tasks_form_type_check" CHECK (form_type in ('purchase_request', 'purchase_order', 'acceptance', 'expense_request', 'travel_expense', 'contract_seal_request', 'general_seal_request', 'invoice_seal_request', 'department_expense', 'project_expense', 'revenue_expense', 'minor_expense', 'asset_transfer', 'custom')),
	CONSTRAINT "seal_fulfillment_tasks_status_check" CHECK ("seal_fulfillment_tasks"."status" in ('pending_stamp', 'stamped'))
);
--> statement-breakpoint
CREATE TABLE "seal_stamped_edition_files" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"edition_id" uuid NOT NULL,
	"attachment_id" uuid NOT NULL,
	"original_file_name" text NOT NULL,
	"stamped_file_name" text NOT NULL,
	"storage_path" text NOT NULL,
	"file_size_bytes" bigint NOT NULL,
	"sha256" text NOT NULL,
	"box_count" integer DEFAULT 0 NOT NULL,
	"enable_perforation" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "seal_stamped_edition_files_path_key" UNIQUE("storage_path"),
	CONSTRAINT "seal_stamped_edition_files_edition_attachment_key" UNIQUE("edition_id","attachment_id"),
	CONSTRAINT "seal_stamped_edition_files_size_check" CHECK ("seal_stamped_edition_files"."file_size_bytes" > 0)
);
--> statement-breakpoint
CREATE TABLE "seal_stamped_editions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"task_id" uuid NOT NULL,
	"form_type" text NOT NULL,
	"form_id" uuid NOT NULL,
	"case_number" text NOT NULL,
	"edition_number" integer NOT NULL,
	"stamped_by_employee_id" uuid NOT NULL,
	"stamped_at" timestamp with time zone DEFAULT now() NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"placements_snapshot" jsonb DEFAULT '[]'::jsonb NOT NULL,
	CONSTRAINT "seal_stamped_editions_task_edition_key" UNIQUE("task_id","edition_number"),
	CONSTRAINT "seal_stamped_editions_form_type_check" CHECK (form_type in ('purchase_request', 'purchase_order', 'acceptance', 'expense_request', 'travel_expense', 'contract_seal_request', 'general_seal_request', 'invoice_seal_request', 'department_expense', 'project_expense', 'revenue_expense', 'minor_expense', 'asset_transfer', 'custom')),
	CONSTRAINT "seal_stamped_editions_number_check" CHECK ("seal_stamped_editions"."edition_number" >= 1)
);
--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_type_check";--> statement-breakpoint
ALTER TABLE "attachment_seal_placements" ADD COLUMN "ai_suggested_placements" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "attachment_seal_placements" ADD COLUMN "ai_reason" text;--> statement-breakpoint
ALTER TABLE "company_profiles" ADD COLUMN "seal_officer_employee_id" uuid;--> statement-breakpoint
ALTER TABLE "employee_access_roles" ADD CONSTRAINT "employee_access_roles_employee_fkey" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employee_access_roles" ADD CONSTRAINT "employee_access_roles_role_fkey" FOREIGN KEY ("role_code") REFERENCES "public"."access_roles"("code") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seal_edition_deliveries" ADD CONSTRAINT "seal_edition_deliveries_edition_fkey" FOREIGN KEY ("edition_id") REFERENCES "public"."seal_stamped_editions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seal_edition_deliveries" ADD CONSTRAINT "seal_edition_deliveries_employee_fkey" FOREIGN KEY ("recipient_employee_id") REFERENCES "public"."employees"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seal_fulfillment_tasks" ADD CONSTRAINT "seal_fulfillment_tasks_applicant_fkey" FOREIGN KEY ("applicant_employee_id") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seal_fulfillment_tasks" ADD CONSTRAINT "seal_fulfillment_tasks_assigned_fkey" FOREIGN KEY ("assigned_employee_id") REFERENCES "public"."employees"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seal_fulfillment_tasks" ADD CONSTRAINT "seal_fulfillment_tasks_last_stamper_fkey" FOREIGN KEY ("last_stamped_by_employee_id") REFERENCES "public"."employees"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seal_stamped_edition_files" ADD CONSTRAINT "seal_stamped_edition_files_edition_fkey" FOREIGN KEY ("edition_id") REFERENCES "public"."seal_stamped_editions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seal_stamped_edition_files" ADD CONSTRAINT "seal_stamped_edition_files_attachment_fkey" FOREIGN KEY ("attachment_id") REFERENCES "public"."attachments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seal_stamped_editions" ADD CONSTRAINT "seal_stamped_editions_task_fkey" FOREIGN KEY ("task_id") REFERENCES "public"."seal_fulfillment_tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seal_stamped_editions" ADD CONSTRAINT "seal_stamped_editions_stamper_fkey" FOREIGN KEY ("stamped_by_employee_id") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "employee_access_roles_role_idx" ON "employee_access_roles" USING btree ("role_code");--> statement-breakpoint
CREATE INDEX "seal_edition_deliveries_edition_idx" ON "seal_edition_deliveries" USING btree ("edition_id");--> statement-breakpoint
CREATE INDEX "seal_fulfillment_tasks_status_idx" ON "seal_fulfillment_tasks" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "seal_fulfillment_tasks_assigned_idx" ON "seal_fulfillment_tasks" USING btree ("assigned_employee_id","status");--> statement-breakpoint
CREATE INDEX "seal_stamped_editions_form_idx" ON "seal_stamped_editions" USING btree ("form_type","form_id","edition_number");--> statement-breakpoint
ALTER TABLE "company_profiles" ADD CONSTRAINT "company_profiles_seal_officer_fkey" FOREIGN KEY ("seal_officer_employee_id") REFERENCES "public"."employees"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attachment_seal_placements" ADD CONSTRAINT "attachment_seal_placements_ai_array_check" CHECK (jsonb_typeof("attachment_seal_placements"."ai_suggested_placements") = 'array');--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_type_check" CHECK (type in ('approval_requested', 'request_returned', 'request_approved', 'seal_requested', 'seal_delivered'));--> statement-breakpoint
INSERT INTO "access_roles" ("code", "name", "description", "is_system", "active")
VALUES (
  'seal_custodian',
  '用印管理員',
  '負責簽核通過後之文件 AI 用印檢核、印鑑位置調整／新增、版次產出與寄送給申請人。',
  true,
  true
)
ON CONFLICT ("code") DO UPDATE
SET "name" = EXCLUDED."name",
    "description" = EXCLUDED."description",
    "is_system" = true,
    "active" = true;--> statement-breakpoint
INSERT INTO "access_role_permissions" ("role_id", "permission")
SELECT r.id, p.permission
FROM "access_roles" r
CROSS JOIN (VALUES ('seals.execute'), ('forms.read_all')) AS p(permission)
WHERE r.code = 'seal_custodian'
ON CONFLICT DO NOTHING;--> statement-breakpoint
INSERT INTO "access_role_permissions" ("role_id", "permission")
SELECT r.id, 'seals.execute'
FROM "access_roles" r
WHERE r.code = 'admin'
ON CONFLICT DO NOTHING;--> statement-breakpoint
INSERT INTO "employee_access_roles" ("employee_id", "role_code")
SELECT "id", "role"
FROM "employees"
ON CONFLICT DO NOTHING;