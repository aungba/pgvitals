ALTER TABLE "pooler_snapshots" ADD COLUMN "user_name" text;
ALTER TABLE "pooler_snapshots" ADD COLUMN "max_wait_ms" double precision;
ALTER TABLE "monitored_databases" ADD COLUMN "check_status" jsonb DEFAULT '{}'::jsonb NOT NULL;
