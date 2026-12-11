CREATE TABLE IF NOT EXISTS "employee_oauth_tokens" (
	"email" text PRIMARY KEY NOT NULL,
	"employee_id" uuid,
	"encrypted_access_token" text,
	"encrypted_refresh_token" text,
	"expires_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$
BEGIN
	IF NOT EXISTS (
		SELECT 1 FROM pg_constraint WHERE conname = 'employee_oauth_tokens_employee_fkey'
	) THEN
		ALTER TABLE "employee_oauth_tokens"
			ADD CONSTRAINT "employee_oauth_tokens_employee_fkey"
			FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id")
			ON DELETE cascade ON UPDATE no action;
	END IF;
END
$$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "employee_oauth_tokens_employee_idx" ON "employee_oauth_tokens" USING btree ("employee_id");
