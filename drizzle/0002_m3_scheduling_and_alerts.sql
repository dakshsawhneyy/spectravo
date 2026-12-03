CREATE TABLE "alerts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"post_variant_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"channel" text NOT NULL,
	"dedupe_key" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"tries" integer DEFAULT 0 NOT NULL,
	"next_try_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_error" text,
	"sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "alerts_dedupe_key_unique" UNIQUE("dedupe_key"),
	CONSTRAINT "alerts_kind_known" CHECK ("alerts"."kind" in ('live', 'failed', 'missed', 'unknown_stuck')),
	CONSTRAINT "alerts_channel_known" CHECK ("alerts"."channel" in ('discord', 'ntfy')),
	CONSTRAINT "alerts_status_known" CHECK ("alerts"."status" in ('pending', 'sent', 'gave_up'))
);
--> statement-breakpoint
ALTER TABLE "post_variants" DROP CONSTRAINT "post_variants_status_known";--> statement-breakpoint
ALTER TABLE "post_variants" ADD COLUMN "retry_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "post_variants" ADD COLUMN "attempts_at_schedule" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "alerts" ADD CONSTRAINT "alerts_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "alerts" ADD CONSTRAINT "alerts_variant_fk" FOREIGN KEY ("workspace_id","post_variant_id") REFERENCES "public"."post_variants"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "alerts_due_idx" ON "alerts" USING btree ("status","next_try_at");--> statement-breakpoint
ALTER TABLE "post_variants" ADD CONSTRAINT "post_variants_retry_only_when_scheduled" CHECK ("post_variants"."retry_at" is null or "post_variants"."status" = 'scheduled');--> statement-breakpoint
ALTER TABLE "post_variants" ADD CONSTRAINT "post_variants_status_known" CHECK ("post_variants"."status" in ('draft', 'scheduled', 'publishing', 'published', 'failed', 'paused', 'cancelled', 'missed'));