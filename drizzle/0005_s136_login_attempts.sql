CREATE TABLE "login_attempts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"bucket" text NOT NULL,
	"key_hash" text NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "login_attempts_bucket_known" CHECK ("login_attempts"."bucket" in ('pair', 'account', 'ip'))
);
--> statement-breakpoint
CREATE INDEX "login_attempts_bucket_key_at_idx" ON "login_attempts" USING btree ("bucket","key_hash","at");