ALTER TYPE "alert_type" ADD VALUE IF NOT EXISTS 'cpu_pressure';
ALTER TYPE "alert_type" ADD VALUE IF NOT EXISTS 'plan_regression';
ALTER TABLE "monitored_databases" ADD COLUMN "cpu_cores" integer;
ALTER TABLE "snapshots" ADD COLUMN "server_connection_count" integer;
ALTER TABLE "snapshots" ADD COLUMN "on_cpu_count" integer;
