CREATE INDEX IF NOT EXISTS "idx_root_cause_hints_db_time" ON "root_cause_hints" USING btree ("monitored_db_id","detected_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_root_cause_hints_snapshot" ON "root_cause_hints" USING btree ("snapshot_id");
