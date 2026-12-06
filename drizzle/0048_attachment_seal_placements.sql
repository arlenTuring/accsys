CREATE TABLE "attachment_seal_placements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"attachment_id" uuid NOT NULL,
	"form_type" text NOT NULL,
	"form_id" uuid NOT NULL,
	"placements" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"enable_perforation" boolean DEFAULT false NOT NULL,
	"perforation_seal_id" uuid,
	"stamped_storage_path" text,
	"stamped_at" timestamp with time zone,
	"updated_by_employee_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "attachment_seal_placements_attachment_id_key" UNIQUE("attachment_id"),
	CONSTRAINT "attachment_seal_placements_form_type_check" CHECK (form_type in ('purchase_request', 'purchase_order', 'acceptance', 'expense_request', 'travel_expense', 'contract_seal_request', 'general_seal_request', 'invoice_seal_request', 'department_expense', 'project_expense', 'revenue_expense', 'minor_expense', 'asset_transfer', 'custom')),
	CONSTRAINT "attachment_seal_placements_array_check" CHECK (jsonb_typeof("attachment_seal_placements"."placements") = 'array')
);
--> statement-breakpoint
ALTER TABLE "attachment_seal_placements" ADD CONSTRAINT "attachment_seal_placements_attachment_id_fkey" FOREIGN KEY ("attachment_id") REFERENCES "public"."attachments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attachment_seal_placements" ADD CONSTRAINT "attachment_seal_placements_perforation_seal_id_fkey" FOREIGN KEY ("perforation_seal_id") REFERENCES "public"."company_seals"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attachment_seal_placements" ADD CONSTRAINT "attachment_seal_placements_updated_by_fkey" FOREIGN KEY ("updated_by_employee_id") REFERENCES "public"."employees"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "attachment_seal_placements_form_idx" ON "attachment_seal_placements" USING btree ("form_type","form_id");