ALTER TABLE "company_announcements" ADD COLUMN "form_key" text;--> statement-breakpoint
CREATE UNIQUE INDEX "company_announcements_form_key_idx" ON "company_announcements" USING btree ("form_key");