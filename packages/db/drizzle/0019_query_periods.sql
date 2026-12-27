ALTER TABLE "query_stats" ALTER COLUMN "calls" SET DATA TYPE bigint;
ALTER TABLE "query_stats" ADD COLUMN "period_started_at" timestamp with time zone;
ALTER TABLE "query_stats" ADD COLUMN "period_calls" bigint;
ALTER TABLE "query_stats" ADD COLUMN "period_time_ms" double precision;
ALTER TABLE "query_stats" ADD COLUMN "period_rows" bigint;
ALTER TABLE "query_stats" ADD COLUMN "period_blks_hit" bigint;
ALTER TABLE "query_stats" ADD COLUMN "period_blks_read" bigint;
ALTER TABLE "query_stats" ADD COLUMN "period_temp_blks_written" bigint;
