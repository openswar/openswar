CREATE TABLE "workspace_limits" (
	"workspace_id" text PRIMARY KEY NOT NULL,
	"requests_per_minute" integer,
	"concurrency" integer,
	"tts_characters" bigint,
	"stt_seconds" bigint,
	"note" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "api_key" ADD COLUMN "rate_limit_rpm" integer;--> statement-breakpoint
ALTER TABLE "api_key" ADD COLUMN "quota_tts_characters" bigint;--> statement-breakpoint
ALTER TABLE "api_key" ADD COLUMN "quota_stt_seconds" bigint;--> statement-breakpoint
ALTER TABLE "workspace_limits" ADD CONSTRAINT "workspace_limits_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;