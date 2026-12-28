ALTER TABLE "alerts" ADD COLUMN IF NOT EXISTS "last_seen_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "db_error_stats" ADD COLUMN IF NOT EXISTS "commits_count" bigint;--> statement-breakpoint
ALTER TABLE "log_insights" ADD COLUMN IF NOT EXISTS "share" double precision;
