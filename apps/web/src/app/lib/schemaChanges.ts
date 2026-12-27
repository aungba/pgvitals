import type { SchemaEvent } from "./api";
import { formatDay } from "./format";

export type ChangeGroup = "created" | "dropped" | "changed";

/** Older versions could save "alter_table". */
export const CHANGES: Record<string, { label: string; group: ChangeGroup }> = {
  create_table: { label: "Table created", group: "created" },
  drop_table: { label: "Table dropped", group: "dropped" },
  add_column: { label: "Column added", group: "created" },
  drop_column: { label: "Column dropped", group: "dropped" },
  alter_column: { label: "Column changed", group: "changed" },
  create_index: { label: "Index created", group: "created" },
  drop_index: { label: "Index dropped", group: "dropped" },
  alter_index: { label: "Index changed", group: "changed" },
  alter_table: { label: "Table changed", group: "changed" },
};

export const changeOf = (type: string) => CHANGES[type] ?? { label: type.replace(/_/g, " "), group: "changed" as const };

const text = (value: unknown) => (typeof value === "string" ? value : "");

/** What exactly changed: `before` only for something that had another form. */
export function describeChange({ details }: SchemaEvent): { before?: string; after?: string } {
  if (!details) return {};
  if (details.from !== undefined || details.to !== undefined) return { before: text(details.from), after: text(details.to) };
  if (details.definition) return { after: text(details.definition) };
  if (details.dataType) return { after: `${text(details.dataType)}${details.nullable === false ? " NOT NULL" : ""}` };
  return details.tableName ? { after: `on ${text(details.tableName)}` } : {};
}

/** Changes that contain every word of the search, by day, in their own order. */
export function byDay(events: SchemaEvent[], search: string): { day: string; events: SchemaEvent[] }[] {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  const days = new Map<string, SchemaEvent[]>();
  for (const e of events) {
    const { before = "", after = "" } = describeChange(e);
    const all = `${changeOf(e.eventType).label} ${e.objectName} ${before} ${after}`.toLowerCase();
    if (!words.every((w) => all.includes(w))) continue;
    const day = formatDay(e.detectedAt);
    days.set(day, [...(days.get(day) ?? []), e]);
  }
  return [...days].map(([day, list]) => ({ day, events: list }));
}
