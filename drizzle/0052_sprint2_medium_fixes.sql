-- ISS-100: Ensure at most one default personal electronic signature per employee
UPDATE "employee_signatures"
SET "is_default" = false, "updated_at" = now()
WHERE "active" = false AND "is_default" = true;
--> statement-breakpoint
WITH ranked_defaults AS (
  SELECT
    "id",
    ROW_NUMBER() OVER (
      PARTITION BY "employee_id"
      ORDER BY "updated_at" DESC, "created_at" DESC, "id" DESC
    ) AS rn
  FROM "employee_signatures"
  WHERE "is_default" = true
)
UPDATE "employee_signatures" AS es
SET "is_default" = false, "updated_at" = now()
FROM ranked_defaults AS rd
WHERE es."id" = rd."id" AND rd.rn > 1;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "employee_signatures_one_default_per_employee_idx"
  ON "employee_signatures" USING btree ("employee_id")
  WHERE ("is_default" = true);
--> statement-breakpoint
-- ISS-079: Supplier active/inactive status management & optimistic locking version
ALTER TABLE "suppliers" ADD COLUMN IF NOT EXISTS "is_active" boolean DEFAULT true NOT NULL;
--> statement-breakpoint
ALTER TABLE "suppliers" ADD COLUMN IF NOT EXISTS "version" integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
ALTER TABLE "suppliers" ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone DEFAULT now() NOT NULL;
