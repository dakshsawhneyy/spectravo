CREATE TABLE "oauth_states" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"platform" text NOT NULL,
	"state_hash" text NOT NULL,
	"code_verifier_enc" text,
	"key_version" integer,
	"redirect_uri" text NOT NULL,
	"purpose" text NOT NULL,
	"expected_account_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "oauth_states_state_hash_unique" UNIQUE("state_hash"),
	CONSTRAINT "oauth_states_platform_known" CHECK ("oauth_states"."platform" in ('x', 'linkedin')),
	CONSTRAINT "oauth_states_purpose_known" CHECK ("oauth_states"."purpose" in ('connect', 'reconnect')),
	CONSTRAINT "oauth_states_verifier_has_key_version" CHECK (("oauth_states"."code_verifier_enc" is null) = ("oauth_states"."key_version" is null))
);
--> statement-breakpoint
CREATE TABLE "platform_apps" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"platform" text NOT NULL,
	"client_id" text NOT NULL,
	"client_secret_enc" text NOT NULL,
	"key_version" integer NOT NULL,
	"redirect_uri" text NOT NULL,
	"credential_source" text DEFAULT 'user' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "platform_apps_ws_platform_unique" UNIQUE("workspace_id","platform"),
	CONSTRAINT "platform_apps_ws_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "platform_apps_platform_known" CHECK ("platform_apps"."platform" in ('x', 'linkedin')),
	CONSTRAINT "platform_apps_credential_source_user_only" CHECK ("platform_apps"."credential_source" = 'user')
);
--> statement-breakpoint
ALTER TABLE "alerts" DROP CONSTRAINT "alerts_kind_known";--> statement-breakpoint
ALTER TABLE "alerts" ALTER COLUMN "post_variant_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "alerts" ADD COLUMN "connection_id" uuid;--> statement-breakpoint
ALTER TABLE "connections" ADD COLUMN "hard_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "connections" ADD COLUMN "scopes" text;--> statement-breakpoint
ALTER TABLE "connections" ADD COLUMN "status_reason" text;--> statement-breakpoint
ALTER TABLE "connections" ADD COLUMN "last_check" jsonb;--> statement-breakpoint
ALTER TABLE "connections" ADD COLUMN "last_check_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "oauth_states" ADD CONSTRAINT "oauth_states_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_states" ADD CONSTRAINT "oauth_states_user_fk" FOREIGN KEY ("workspace_id","user_id") REFERENCES "public"."users"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform_apps" ADD CONSTRAINT "platform_apps_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "oauth_states_expires_idx" ON "oauth_states" USING btree ("expires_at");--> statement-breakpoint
ALTER TABLE "alerts" ADD CONSTRAINT "alerts_connection_fk" FOREIGN KEY ("workspace_id","connection_id") REFERENCES "public"."connections"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "connections_one_per_platform_m5" ON "connections" USING btree ("workspace_id","platform") WHERE "connections"."platform" in ('x', 'linkedin');--> statement-breakpoint
ALTER TABLE "alerts" ADD CONSTRAINT "alerts_one_subject" CHECK (("alerts"."post_variant_id" is null) <> ("alerts"."connection_id" is null));--> statement-breakpoint
ALTER TABLE "alerts" ADD CONSTRAINT "alerts_kind_known" CHECK ("alerts"."kind" in ('live', 'failed', 'missed', 'unknown_stuck', 'connection_expiring', 'connection_expired', 'check_needed'));--> statement-breakpoint
ALTER TABLE "connections" ADD CONSTRAINT "connections_status_known" CHECK ("connections"."status" in ('active', 'expired', 'revoked'));