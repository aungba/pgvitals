CREATE TABLE "incidents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"monitored_db_id" uuid NOT NULL REFERENCES "monitored_databases"("id") ON DELETE cascade,
	"group_key" varchar(320) NOT NULL,
	"severity" "alert_severity" NOT NULL,
	"title" varchar(512) NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"last_seen_at" timestamp with time zone NOT NULL,
	"opened_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	"problems" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"cause" jsonb,
	"activity" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"last_notified_at" timestamp with time zone,
	"notified_severity" "alert_severity",
	"acknowledged_at" timestamp with time zone,
	"acknowledged_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "uq_incidents_open" ON "incidents" USING btree ("monitored_db_id","group_key") WHERE "ended_at" IS NULL;
--> statement-breakpoint
CREATE INDEX "idx_incidents_db_time" ON "incidents" USING btree ("monitored_db_id","started_at");
--> statement-breakpoint
CREATE TABLE "incident_notes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"incident_id" uuid NOT NULL REFERENCES "incidents"("id") ON DELETE cascade,
	"author_id" uuid REFERENCES "users"("id") ON DELETE set null,
	"author_name" text NOT NULL,
	"body" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "idx_incident_notes_incident" ON "incident_notes" USING btree ("incident_id","created_at");
--> statement-breakpoint
ALTER TABLE "alerts" ADD COLUMN "incident_id" uuid REFERENCES "incidents"("id") ON DELETE set null;
--> statement-breakpoint
CREATE INDEX "idx_alerts_incident" ON "alerts" USING btree ("incident_id");
