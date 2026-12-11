CREATE TABLE "transcription_job" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text,
	"owner" text NOT NULL,
	"user_id" text,
	"principal" jsonb NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"options" jsonb NOT NULL,
	"filename" text NOT NULL,
	"mime_type" text NOT NULL,
	"size_bytes" bigint NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"locked_until" timestamp with time zone,
	"claim" text,
	"result" jsonb,
	"error" text,
	"history_item_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "transcription_job" ADD CONSTRAINT "transcription_job_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transcription_job" ADD CONSTRAINT "transcription_job_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "transcription_job_due_idx" ON "transcription_job" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "transcription_job_owner_idx" ON "transcription_job" USING btree ("owner","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "transcription_job_expires_idx" ON "transcription_job" USING btree ("expires_at");