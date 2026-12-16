CREATE TABLE "known_browsers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "known_browsers_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
ALTER TABLE "login_attempts" DROP CONSTRAINT "login_attempts_bucket_known";--> statement-breakpoint
ALTER TABLE "known_browsers" ADD CONSTRAINT "known_browsers_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "known_browsers" ADD CONSTRAINT "known_browsers_user_fk" FOREIGN KEY ("workspace_id","user_id") REFERENCES "public"."users"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "login_attempts" ADD CONSTRAINT "login_attempts_bucket_known" CHECK ("login_attempts"."bucket" in ('pair', 'account', 'ip', 'known'));--> statement-breakpoint
-- Hand-written (drizzle-kit does not model triggers): a changed password hash ends every known-browser cookie of that user, whoever changed it
-- (a future "change password" screen, or the recovery command in docs/security.md run by hand). Old cookies must not outlive the password.
CREATE FUNCTION "known_browsers_revoke_on_password_change"() RETURNS trigger AS $$
BEGIN
	DELETE FROM "known_browsers" WHERE "workspace_id" = NEW."workspace_id" AND "user_id" = NEW."id";
	RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "users_password_change_revokes_known_browsers" AFTER UPDATE OF "password_hash" ON "users" FOR EACH ROW WHEN (OLD."password_hash" IS DISTINCT FROM NEW."password_hash") EXECUTE FUNCTION "known_browsers_revoke_on_password_change"();