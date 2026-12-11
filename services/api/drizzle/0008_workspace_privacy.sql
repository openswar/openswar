CREATE TABLE "workspace_privacy" (
	"workspace_id" text PRIMARY KEY NOT NULL,
	"history_retention_days" integer,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "workspace_privacy" ADD CONSTRAINT "workspace_privacy_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;