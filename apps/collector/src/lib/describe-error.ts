import { DrizzleQueryError } from "drizzle-orm";

/** Error text that is safe to show or to put in an alert. */
export function describeError(err: unknown): string {
  // Drizzle's own message contains the whole query and its values
  const source = err instanceof DrizzleQueryError ? (err.cause ?? "Database query failed") : err;
  const message = source instanceof Error ? source.message : String(source);
  return message.slice(0, 500);
}
