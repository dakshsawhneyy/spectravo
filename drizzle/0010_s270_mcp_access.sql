CREATE TABLE "api_tokens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"token_hash" text NOT NULL,
	"prefix" text NOT NULL,
	"scope" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"last_used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"revoked_reason" text,
	CONSTRAINT "api_tokens_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "api_tokens_ws_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "api_tokens_scope_known" CHECK ("api_tokens"."scope" in ('read', 'read_draft')),
	CONSTRAINT "api_tokens_name_length" CHECK (char_length("api_tokens"."name") between 1 and 80),
	CONSTRAINT "api_tokens_revoked_pair" CHECK (("api_tokens"."revoked_at" is null) = ("api_tokens"."revoked_reason" is null)),
	CONSTRAINT "api_tokens_revoked_reason_known" CHECK ("api_tokens"."revoked_reason" is null or "api_tokens"."revoked_reason" in ('owner', 'signed_out_everywhere', 'password_changed'))
);
--> statement-breakpoint
CREATE TABLE "mcp_calls" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"token_id" uuid NOT NULL,
	"tool" text NOT NULL,
	"ok" boolean NOT NULL,
	"code" text NOT NULL,
	"n_created" integer DEFAULT 0 NOT NULL,
	"post_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mcp_calls_n_created_nonneg" CHECK ("mcp_calls"."n_created" >= 0)
);
--> statement-breakpoint
ALTER TABLE "api_tokens" ADD CONSTRAINT "api_tokens_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "api_tokens" ADD CONSTRAINT "api_tokens_user_fk" FOREIGN KEY ("workspace_id","user_id") REFERENCES "public"."users"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_calls" ADD CONSTRAINT "mcp_calls_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_calls" ADD CONSTRAINT "mcp_calls_token_fk" FOREIGN KEY ("workspace_id","token_id") REFERENCES "public"."api_tokens"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "mcp_calls_token_at_idx" ON "mcp_calls" USING btree ("token_id","at");--> statement-breakpoint
CREATE INDEX "mcp_calls_workspace_at_idx" ON "mcp_calls" USING btree ("workspace_id","at");
--> statement-breakpoint
-- Hand-written (drizzle-kit does not model triggers), the same shape as users_password_change_revokes_known_browsers in 0007: a changed password hash
-- ends every AI token of that person, whoever changed it (a future "change password" screen, the recovery runbook run by hand). An old token must not
-- outlive the password. `set password_hash = password_hash` and any other column change revoke nothing; a token that is already revoked keeps its own
-- time and reason. (S-270, mcp-design.md 2.2 / S-226 N4.)
CREATE FUNCTION "api_tokens_revoke_on_password_change"() RETURNS trigger AS $$
BEGIN
	UPDATE "api_tokens" SET "revoked_at" = now(), "revoked_reason" = 'password_changed'
	 WHERE "workspace_id" = NEW."workspace_id" AND "user_id" = NEW."id" AND "revoked_at" IS NULL;
	RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "users_password_change_revokes_api_tokens" AFTER UPDATE OF "password_hash" ON "users" FOR EACH ROW WHEN (OLD."password_hash" IS DISTINCT FROM NEW."password_hash") EXECUTE FUNCTION "api_tokens_revoke_on_password_change"();
