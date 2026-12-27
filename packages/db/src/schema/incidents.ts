import { sql } from "drizzle-orm";
import { index, jsonb, pgTable, text, timestamp, uniqueIndex, uuid, varchar } from "drizzle-orm/pg-core";
import { alertSeverityEnum } from "./alerting.js";
import { monitoredDatabases, users } from "./organizations.js";

/* ===================================================================
   Incidents — problems that belong together, from the first to the last
   =================================================================== */

export const incidents = pgTable(
  "incidents",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    monitoredDbId: uuid("monitored_db_id")
      .references(() => monitoredDatabases.id, { onDelete: "cascade" })
      .notNull(),
    /** What its problems have in common, such as "sessions" or "slot:cdc". */
    groupKey: varchar("group_key", { length: 320 }).notNull(),
    severity: alertSeverityEnum("severity").notNull(),
    title: varchar("title", { length: 512 }).notNull(),
    /** When its first problem was seen. */
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull(),
    /** Null until a second check, or an alert, confirms it. Those aren't shown. */
    openedAt: timestamp("opened_at", { withTimezone: true }),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    /** By rule type: when it was seen, and its worst measurements. */
    problems: jsonb("problems").default({}).notNull(),
    /** The most likely cause when it was last looked for. */
    cause: jsonb("cause"),
    /** What happened to the incident itself: opened, joined, message sent, acknowledged, ended. */
    activity: jsonb("activity").default([]).notNull(),
    lastNotifiedAt: timestamp("last_notified_at", { withTimezone: true }),
    notifiedSeverity: alertSeverityEnum("notified_severity"),
    acknowledgedAt: timestamp("acknowledged_at", { withTimezone: true }),
    acknowledgedBy: text("acknowledged_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("uq_incidents_open").on(table.monitoredDbId, table.groupKey).where(sql`${table.endedAt} IS NULL`),
    index("idx_incidents_db_time").on(table.monitoredDbId, table.startedAt),
  ]
);

export const incidentNotes = pgTable(
  "incident_notes",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    incidentId: uuid("incident_id")
      .references(() => incidents.id, { onDelete: "cascade" })
      .notNull(),
    authorId: uuid("author_id").references(() => users.id, { onDelete: "set null" }),
    /** Kept here, so a note still says who wrote it after they leave. */
    authorName: text("author_name").notNull(),
    body: text("body").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index("idx_incident_notes_incident").on(table.incidentId, table.createdAt)]
);
