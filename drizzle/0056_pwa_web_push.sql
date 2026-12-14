CREATE TABLE "employee_push_preferences" (
	"employee_id" uuid PRIMARY KEY NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"notify_action_required" boolean DEFAULT true NOT NULL,
	"notify_general_updates" boolean DEFAULT false NOT NULL,
	"quiet_hours_enabled" boolean DEFAULT true NOT NULL,
	"quiet_start_hour" integer DEFAULT 20 NOT NULL,
	"quiet_end_hour" integer DEFAULT 8 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "employee_push_preferences_hours_check" CHECK ("employee_push_preferences"."quiet_start_hour" between 0 and 23 and "employee_push_preferences"."quiet_end_hour" between 0 and 23)
);
--> statement-breakpoint
CREATE TABLE "system_vapid_keys" (
	"code" text PRIMARY KEY DEFAULT 'default' NOT NULL,
	"public_key" text NOT NULL,
	"encrypted_private_key" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "web_push_subscriptions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"employee_id" uuid NOT NULL,
	"endpoint" text NOT NULL,
	"p256dh" text NOT NULL,
	"encrypted_auth" text NOT NULL,
	"device_label" text DEFAULT '' NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"failure_count" integer DEFAULT 0 NOT NULL,
	"last_success_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "web_push_subscriptions_endpoint_key" UNIQUE("endpoint"),
	CONSTRAINT "web_push_subscriptions_endpoint_https_check" CHECK (left("web_push_subscriptions"."endpoint", 8) = 'https://')
);
--> statement-breakpoint
ALTER TABLE "employee_push_preferences" ADD CONSTRAINT "employee_push_preferences_employee_fkey" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "web_push_subscriptions" ADD CONSTRAINT "web_push_subscriptions_employee_fkey" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "web_push_subscriptions_employee_active_idx" ON "web_push_subscriptions" USING btree ("employee_id","active");