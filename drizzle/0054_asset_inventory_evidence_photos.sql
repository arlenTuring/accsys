CREATE TABLE IF NOT EXISTS "asset_inventory_line_photos" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "batch_id" uuid NOT NULL,
  "line_id" uuid NOT NULL,
  "uploaded_by_employee_id" uuid NOT NULL,
  "storage_path" text NOT NULL,
  "file_name" text NOT NULL,
  "mime_type" text NOT NULL,
  "file_size_bytes" bigint NOT NULL,
  "sha256" text NOT NULL,
  "scan_status" text NOT NULL DEFAULT 'pending',
  "scanned_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "asset_inventory_line_photos_path_uidx" UNIQUE ("storage_path"),
  CONSTRAINT "asset_inventory_line_photos_size_check" CHECK (file_size_bytes > 0 AND file_size_bytes <= 52428800),
  CONSTRAINT "asset_inventory_line_photos_scan_check" CHECK (
    scan_status in ('pending', 'clean', 'infected', 'scan_failed', 'unscanned')
  )
);--> statement-breakpoint
ALTER TABLE "asset_inventory_line_photos" ADD CONSTRAINT "asset_inventory_line_photos_batch_fkey"
  FOREIGN KEY ("batch_id") REFERENCES "public"."asset_inventory_batches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_inventory_line_photos" ADD CONSTRAINT "asset_inventory_line_photos_line_fkey"
  FOREIGN KEY ("line_id") REFERENCES "public"."asset_inventory_lines"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_inventory_line_photos" ADD CONSTRAINT "asset_inventory_line_photos_uploader_fkey"
  FOREIGN KEY ("uploaded_by_employee_id") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "asset_inventory_line_photos_batch_idx"
  ON "asset_inventory_line_photos" ("batch_id", "created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "asset_inventory_line_photos_line_idx"
  ON "asset_inventory_line_photos" ("line_id", "created_at");
