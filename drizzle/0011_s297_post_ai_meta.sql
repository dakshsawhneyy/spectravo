CREATE TABLE "post_ai_meta" (
	"post_id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"token_id" uuid NOT NULL,
	"client_name" text,
	"suggested_at" timestamp with time zone,
	"suggested_timezone" text,
	"note" text,
	"ai_revision" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "post_ai_meta_revision_positive" CHECK ("post_ai_meta"."ai_revision" >= 1),
	CONSTRAINT "post_ai_meta_note_length" CHECK ("post_ai_meta"."note" is null or char_length("post_ai_meta"."note") <= 280),
	CONSTRAINT "post_ai_meta_client_name_length" CHECK ("post_ai_meta"."client_name" is null or char_length("post_ai_meta"."client_name") <= 80)
);
--> statement-breakpoint
ALTER TABLE "post_ai_meta" ADD CONSTRAINT "post_ai_meta_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "post_ai_meta" ADD CONSTRAINT "post_ai_meta_post_fk" FOREIGN KEY ("workspace_id","post_id") REFERENCES "public"."posts"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "post_ai_meta" ADD CONSTRAINT "post_ai_meta_token_fk" FOREIGN KEY ("workspace_id","token_id") REFERENCES "public"."api_tokens"("workspace_id","id") ON DELETE no action ON UPDATE no action;