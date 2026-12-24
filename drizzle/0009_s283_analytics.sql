CREATE TABLE "account_snapshots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"day" date NOT NULL,
	"followers" bigint NOT NULL,
	"read_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "account_snapshots_connection_day_unique" UNIQUE("connection_id","day"),
	CONSTRAINT "account_snapshots_followers_not_negative" CHECK ("account_snapshots"."followers" >= 0)
);
--> statement-breakpoint
CREATE TABLE "analytics_reads" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"mode" text NOT NULL,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"outcome" text NOT NULL,
	"http_status" integer,
	"asked" integer,
	"returned" integer,
	"est_micro_usd" bigint DEFAULT 0 NOT NULL,
	"price_basis" text,
	CONSTRAINT "analytics_reads_kind_known" CHECK ("analytics_reads"."kind" in ('posts', 'followers')),
	CONSTRAINT "analytics_reads_mode_known" CHECK ("analytics_reads"."mode" in ('bluesky', 'x_lookup', 'x_user')),
	CONSTRAINT "analytics_reads_outcome_known" CHECK ("analytics_reads"."outcome" in ('reserved', 'ok', 'unreachable', 'rate_limited', 'server_error', 'unreadable', 'rejected', 'login_ended', 'login_rejected', 'credits_empty', 'no_token', 'account_not_found', 'account_deactivated', 'account_suspended')),
	CONSTRAINT "analytics_reads_estimate_not_negative" CHECK ("analytics_reads"."est_micro_usd" >= 0),
	CONSTRAINT "analytics_reads_estimate_has_basis" CHECK ("analytics_reads"."est_micro_usd" = 0 or "analytics_reads"."price_basis" is not null)
);
--> statement-breakpoint
CREATE TABLE "analytics_state" (
	"connection_id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"last_ok_at" timestamp with time zone,
	"stop_reason" text,
	"stop_retry_at" timestamp with time zone,
	"stop_connection_updated_at" timestamp with time zone,
	"chains_day" date,
	"chains_today" integer DEFAULT 0 NOT NULL,
	"posts_failures" integer DEFAULT 0 NOT NULL,
	"posts_next_try_at" timestamp with time zone,
	"posts_last_outcome" text,
	"posts_unreadable_streak" integer DEFAULT 0 NOT NULL,
	"posts_unreadable_version" integer,
	"posts_unreadable_retry_at" timestamp with time zone,
	"followers_failures" integer DEFAULT 0 NOT NULL,
	"followers_next_try_at" timestamp with time zone,
	"followers_last_outcome" text,
	"followers_unreadable_streak" integer DEFAULT 0 NOT NULL,
	"followers_unreadable_version" integer,
	"followers_unreadable_retry_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "analytics_state_stop_reason_known" CHECK ("analytics_state"."stop_reason" is null or "analytics_state"."stop_reason" in ('login_ended', 'login_rejected', 'credits_empty')),
	CONSTRAINT "analytics_state_chains_not_negative" CHECK ("analytics_state"."chains_today" >= 0),
	CONSTRAINT "analytics_state_posts_failures_not_negative" CHECK ("analytics_state"."posts_failures" >= 0 and "analytics_state"."posts_unreadable_streak" >= 0),
	CONSTRAINT "analytics_state_followers_failures_not_negative" CHECK ("analytics_state"."followers_failures" >= 0 and "analytics_state"."followers_unreadable_streak" >= 0),
	CONSTRAINT "analytics_state_posts_outcome_known" CHECK ("analytics_state"."posts_last_outcome" is null or "analytics_state"."posts_last_outcome" in ('reserved', 'ok', 'unreachable', 'rate_limited', 'server_error', 'unreadable', 'rejected', 'login_ended', 'login_rejected', 'credits_empty', 'no_token', 'account_not_found', 'account_deactivated', 'account_suspended')),
	CONSTRAINT "analytics_state_followers_outcome_known" CHECK ("analytics_state"."followers_last_outcome" is null or "analytics_state"."followers_last_outcome" in ('reserved', 'ok', 'unreachable', 'rate_limited', 'server_error', 'unreadable', 'rejected', 'login_ended', 'login_rejected', 'credits_empty', 'no_token', 'account_not_found', 'account_deactivated', 'account_suspended')),
	CONSTRAINT "analytics_state_posts_retry_needs_stop" CHECK ("analytics_state"."posts_unreadable_retry_at" is null or "analytics_state"."posts_unreadable_version" is not null),
	CONSTRAINT "analytics_state_followers_retry_needs_stop" CHECK ("analytics_state"."followers_unreadable_retry_at" is null or "analytics_state"."followers_unreadable_version" is not null)
);
--> statement-breakpoint
CREATE TABLE "post_metric_snapshots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"post_variant_id" uuid NOT NULL,
	"slot" text NOT NULL,
	"status" text NOT NULL,
	"read_at" timestamp with time zone DEFAULT now() NOT NULL,
	"likes" bigint,
	"replies" bigint,
	"reposts" bigint,
	"quotes" bigint,
	"bookmarks" bigint,
	"views" bigint,
	"source" text NOT NULL,
	CONSTRAINT "post_metric_snapshots_slot_known" CHECK ("post_metric_snapshots"."slot" in ('d1', 'd7', 'd28')),
	CONSTRAINT "post_metric_snapshots_status_known" CHECK ("post_metric_snapshots"."status" in ('read', 'not_returned', 'unreadable')),
	CONSTRAINT "post_metric_snapshots_source_known" CHECK ("post_metric_snapshots"."source" in ('bluesky_getposts', 'x_lookup')),
	CONSTRAINT "post_metric_snapshots_counts_not_negative" CHECK (("post_metric_snapshots"."likes" is null or "post_metric_snapshots"."likes" >= 0) and ("post_metric_snapshots"."replies" is null or "post_metric_snapshots"."replies" >= 0) and ("post_metric_snapshots"."reposts" is null or "post_metric_snapshots"."reposts" >= 0) and ("post_metric_snapshots"."quotes" is null or "post_metric_snapshots"."quotes" >= 0) and ("post_metric_snapshots"."bookmarks" is null or "post_metric_snapshots"."bookmarks" >= 0) and ("post_metric_snapshots"."views" is null or "post_metric_snapshots"."views" >= 0)),
	CONSTRAINT "post_metric_snapshots_counts_match_status" CHECK (("post_metric_snapshots"."status" = 'read' and "post_metric_snapshots"."likes" is not null and "post_metric_snapshots"."replies" is not null and "post_metric_snapshots"."reposts" is not null and "post_metric_snapshots"."quotes" is not null) or ("post_metric_snapshots"."status" <> 'read' and "post_metric_snapshots"."likes" is null and "post_metric_snapshots"."replies" is null and "post_metric_snapshots"."reposts" is null and "post_metric_snapshots"."quotes" is null and "post_metric_snapshots"."bookmarks" is null and "post_metric_snapshots"."views" is null))
);
--> statement-breakpoint
ALTER TABLE "account_snapshots" ADD CONSTRAINT "account_snapshots_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_snapshots" ADD CONSTRAINT "account_snapshots_connection_fk" FOREIGN KEY ("workspace_id","connection_id") REFERENCES "public"."connections"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "analytics_reads" ADD CONSTRAINT "analytics_reads_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "analytics_reads" ADD CONSTRAINT "analytics_reads_connection_fk" FOREIGN KEY ("workspace_id","connection_id") REFERENCES "public"."connections"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "analytics_state" ADD CONSTRAINT "analytics_state_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "analytics_state" ADD CONSTRAINT "analytics_state_connection_fk" FOREIGN KEY ("workspace_id","connection_id") REFERENCES "public"."connections"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "post_metric_snapshots" ADD CONSTRAINT "post_metric_snapshots_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "post_metric_snapshots" ADD CONSTRAINT "post_metric_snapshots_variant_fk" FOREIGN KEY ("workspace_id","post_variant_id") REFERENCES "public"."post_variants"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "account_snapshots_connection_idx" ON "account_snapshots" USING btree ("workspace_id","connection_id","day");--> statement-breakpoint
CREATE INDEX "analytics_reads_connection_idx" ON "analytics_reads" USING btree ("workspace_id","connection_id","requested_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "analytics_reads_kind_idx" ON "analytics_reads" USING btree ("workspace_id","kind","requested_at");--> statement-breakpoint
CREATE UNIQUE INDEX "post_metric_snapshots_one_read_per_slot" ON "post_metric_snapshots" USING btree ("post_variant_id","slot") WHERE "post_metric_snapshots"."status" = 'read';--> statement-breakpoint
CREATE INDEX "post_metric_snapshots_variant_idx" ON "post_metric_snapshots" USING btree ("workspace_id","post_variant_id","read_at" DESC NULLS LAST);