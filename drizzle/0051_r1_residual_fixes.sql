CREATE TABLE IF NOT EXISTS "company_regulation_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"regulation_id" uuid NOT NULL,
	"revision_number" integer NOT NULL,
	"version_label" text DEFAULT '' NOT NULL,
	"effective_date" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'published' NOT NULL,
	"title" text NOT NULL,
	"summary" text DEFAULT '' NOT NULL,
	"body" text NOT NULL,
	"snapshot" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_by_employee_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "org_levels" ADD COLUMN IF NOT EXISTS "approval_limit" bigint;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "company_regulation_versions" ADD CONSTRAINT "company_regulation_versions_reg_fkey" FOREIGN KEY ("regulation_id") REFERENCES "public"."company_regulations"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "company_regulation_versions_reg_rev_idx" ON "company_regulation_versions" USING btree ("regulation_id","revision_number");--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "org_levels" ADD CONSTRAINT "org_levels_approval_limit_check" CHECK ("org_levels"."approval_limit" is null or "org_levels"."approval_limit" >= 0);
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
INSERT INTO "company_regulation_versions" (
  "regulation_id",
  "revision_number",
  "version_label",
  "effective_date",
  "status",
  "title",
  "summary",
  "body",
  "snapshot",
  "created_by_employee_id",
  "created_at"
)
SELECT
  r."id",
  GREATEST(COALESCE(r."revision_number", 1), 1),
  COALESCE(r."version_label", ''),
  COALESCE(r."effective_date", ''),
  COALESCE(r."status", 'published'),
  r."title",
  COALESCE(r."summary", ''),
  r."body",
  jsonb_build_object(
    'code', r."code",
    'title', r."title",
    'status', r."status",
    'versionLabel', r."version_label",
    'effectiveDate', r."effective_date",
    'summary', r."summary",
    'category', r."category",
    'ownerDepartment', r."owner_department",
    'approverTitle', r."approver_title",
    'relatedForms', r."related_forms",
    'revisionNumber', r."revision_number"
  ),
  COALESCE(r."updated_by_employee_id", r."created_by_employee_id"),
  COALESCE(r."updated_at", r."created_at", now())
FROM "company_regulations" r
WHERE NOT EXISTS (
  SELECT 1 FROM "company_regulation_versions" v WHERE v."regulation_id" = r."id"
);--> statement-breakpoint
DO $$ BEGIN
  IF EXISTS (
    SELECT 1 FROM "employees"
    WHERE "employee_code" NOT IN ('0001', '0002')
      AND "role" = 'admin'
      AND "access_enabled" = true
  ) THEN
    UPDATE "employees"
    SET "role" = 'staff'
    WHERE "employee_code" IN ('0001', '0002') AND "role" = 'admin';

    DELETE FROM "employee_access_roles"
    WHERE "role_code" = 'admin'
      AND "employee_id" IN (
        SELECT "id" FROM "employees" WHERE "employee_code" IN ('0001', '0002')
      );

    INSERT INTO "employee_access_roles" ("employee_id", "role_code")
    SELECT "id", 'staff'
    FROM "employees"
    WHERE "employee_code" IN ('0001', '0002')
    ON CONFLICT ("employee_id", "role_code") DO NOTHING;
  END IF;
END $$;
