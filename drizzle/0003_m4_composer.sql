CREATE TABLE "variant_copies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"post_variant_id" uuid NOT NULL,
	"text" text NOT NULL,
	"copied_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "variant_suggestions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"post_variant_id" uuid NOT NULL,
	"source" text NOT NULL,
	"producer" text NOT NULL,
	"base_text" text NOT NULL,
	"suggested_text" text NOT NULL,
	"suggested_parts" jsonb,
	"status" text DEFAULT 'shown' NOT NULL,
	"content_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone,
	CONSTRAINT "variant_suggestions_source_known" CHECK ("variant_suggestions"."source" in ('rules', 'ai')),
	CONSTRAINT "variant_suggestions_status_known" CHECK ("variant_suggestions"."status" in ('shown', 'accepted', 'dismissed'))
);
--> statement-breakpoint
DROP INDEX "post_variants_post_connection_unique";--> statement-breakpoint
ALTER TABLE "post_variants" ALTER COLUMN "connection_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "post_variants" ADD COLUMN "pending_platform" text;--> statement-breakpoint
ALTER TABLE "post_variants" ADD COLUMN "linked" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "post_variants" ADD COLUMN "included" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "post_variants" ADD COLUMN "thread_position" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN "revision" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "variant_copies" ADD CONSTRAINT "variant_copies_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "variant_copies" ADD CONSTRAINT "variant_copies_variant_fk" FOREIGN KEY ("workspace_id","post_variant_id") REFERENCES "public"."post_variants"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "variant_suggestions" ADD CONSTRAINT "variant_suggestions_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "variant_suggestions" ADD CONSTRAINT "variant_suggestions_variant_fk" FOREIGN KEY ("workspace_id","post_variant_id") REFERENCES "public"."post_variants"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "variant_copies_variant_idx" ON "variant_copies" USING btree ("post_variant_id","copied_at");--> statement-breakpoint
CREATE INDEX "variant_suggestions_variant_idx" ON "variant_suggestions" USING btree ("post_variant_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "variant_suggestions_variant_hash_unique" ON "variant_suggestions" USING btree ("post_variant_id","content_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "post_variants_post_connection_position_unique" ON "post_variants" USING btree ("post_id","connection_id","thread_position");--> statement-breakpoint
CREATE UNIQUE INDEX "post_variants_post_pending_position_unique" ON "post_variants" USING btree ("post_id","pending_platform","thread_position") WHERE "post_variants"."pending_platform" is not null;--> statement-breakpoint
CREATE INDEX "posts_workspace_updated_idx" ON "posts" USING btree ("workspace_id","updated_at");--> statement-breakpoint
ALTER TABLE "post_variants" ADD CONSTRAINT "post_variants_connection_xor_pending" CHECK (("post_variants"."connection_id" is null) <> ("post_variants"."pending_platform" is null));--> statement-breakpoint
ALTER TABLE "post_variants" ADD CONSTRAINT "post_variants_pending_platform_known" CHECK ("post_variants"."pending_platform" is null or "post_variants"."pending_platform" in ('bluesky', 'x', 'linkedin', 'threads'));--> statement-breakpoint
ALTER TABLE "post_variants" ADD CONSTRAINT "post_variants_pending_only_draft" CHECK ("post_variants"."pending_platform" is null or "post_variants"."status" = 'draft');--> statement-breakpoint
ALTER TABLE "post_variants" ADD CONSTRAINT "post_variants_included_or_draft" CHECK ("post_variants"."included" or "post_variants"."status" = 'draft');--> statement-breakpoint
ALTER TABLE "post_variants" ADD CONSTRAINT "post_variants_thread_position_nonneg" CHECK ("post_variants"."thread_position" >= 0);