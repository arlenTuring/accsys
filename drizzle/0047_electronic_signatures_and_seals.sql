CREATE TABLE "approval_step_signatures" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"form_type" text NOT NULL,
	"form_id" uuid NOT NULL,
	"step_order" integer NOT NULL,
	"signer_employee_id" uuid NOT NULL,
	"signature_id" uuid,
	"image_data_url" text NOT NULL,
	"width_px" integer NOT NULL,
	"height_px" integer NOT NULL,
	"signed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "approval_step_signatures_form_step_key" UNIQUE("form_type","form_id","step_order"),
	CONSTRAINT "approval_step_signatures_form_type_check" CHECK (form_type in ('purchase_request', 'purchase_order', 'acceptance', 'expense_request', 'travel_expense', 'contract_seal_request', 'general_seal_request', 'invoice_seal_request', 'department_expense', 'project_expense', 'revenue_expense', 'minor_expense', 'asset_transfer', 'custom')),
	CONSTRAINT "approval_step_signatures_step_order_check" CHECK ("approval_step_signatures"."step_order" >= 0)
);
--> statement-breakpoint
CREATE TABLE "company_seals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_code" text DEFAULT 'default' NOT NULL,
	"name" text NOT NULL,
	"seal_type" text NOT NULL,
	"width_mm" numeric(6, 2) NOT NULL,
	"height_mm" numeric(6, 2) NOT NULL,
	"image_data_url" text NOT NULL,
	"auto_stamp_internal_forms" boolean DEFAULT false NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_by_employee_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "company_seals_seal_type_check" CHECK ("company_seals"."seal_type" in ('registration_seal', 'contract_seal', 'small_seal', 'invoice_seal', 'bank_seal', 'customs_seal', 'perforation', 'other')),
	CONSTRAINT "company_seals_dimensions_mm_check" CHECK ("company_seals"."width_mm" >= 5 and "company_seals"."width_mm" <= 120 and "company_seals"."height_mm" >= 5 and "company_seals"."height_mm" <= 120),
	CONSTRAINT "company_seals_data_url_check" CHECK (left("company_seals"."image_data_url", 14) = 'data:image/png' and char_length("company_seals"."image_data_url") <= 1200000)
);
--> statement-breakpoint
CREATE TABLE "employee_signatures" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"employee_id" uuid NOT NULL,
	"label" text DEFAULT '預設簽名' NOT NULL,
	"image_data_url" text NOT NULL,
	"width_px" integer NOT NULL,
	"height_px" integer NOT NULL,
	"is_default" boolean DEFAULT true NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "employee_signatures_dimensions_check" CHECK ("employee_signatures"."width_px" > 0 and "employee_signatures"."height_px" > 0),
	CONSTRAINT "employee_signatures_data_url_check" CHECK (left("employee_signatures"."image_data_url", 14) = 'data:image/png' and char_length("employee_signatures"."image_data_url") <= 600000)
);
--> statement-breakpoint
ALTER TABLE "approval_step_signatures" ADD CONSTRAINT "approval_step_signatures_signer_employee_id_fkey" FOREIGN KEY ("signer_employee_id") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_step_signatures" ADD CONSTRAINT "approval_step_signatures_signature_id_fkey" FOREIGN KEY ("signature_id") REFERENCES "public"."employee_signatures"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "company_seals" ADD CONSTRAINT "company_seals_created_by_employee_id_fkey" FOREIGN KEY ("created_by_employee_id") REFERENCES "public"."employees"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employee_signatures" ADD CONSTRAINT "employee_signatures_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "approval_step_signatures_form_idx" ON "approval_step_signatures" USING btree ("form_type","form_id");--> statement-breakpoint
CREATE INDEX "company_seals_company_active_idx" ON "company_seals" USING btree ("company_code","active","sort_order");--> statement-breakpoint
CREATE INDEX "employee_signatures_employee_active_idx" ON "employee_signatures" USING btree ("employee_id","active");