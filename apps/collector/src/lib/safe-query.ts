import postgres from "postgres";
import { globalClientPool } from "./client-pool.js";

const DEFAULT_TIMEOUT_MS = 10_000;

/**
 * Quick check that a SQL string starts like a read-only statement.
 * It only looks at the first keyword; queryReadOnly is what prevents writes.
 */
export function assertReadOnly(sql: string): void {
  // Normalize: strip leading whitespace, comments, and get the first keyword
  const normalized = sql
    .replace(/\/\*[\s\S]*?\*\//g, "") // remove block comments
    .replace(/--.*$/gm, "")           // remove line comments
    .trimStart();

  const firstKeyword = normalized.split(/\s+/)[0]?.toUpperCase();

  const allowedKeywords = new Set([
    "SELECT",
    "SHOW",
    "WITH",
    "EXPLAIN",
  ]);

  if (!firstKeyword || !allowedKeywords.has(firstKeyword)) {
    throw new Error(
      `Unsafe SQL rejected: only SELECT/SHOW/WITH/EXPLAIN statements are allowed. Got: "${firstKeyword}"`
    );
  }
}

/** Marks our own statements, so that pg_stat_statements can tell them from the customer's. */
export const OWN_QUERY = "/* pgvitals */";
/** After the first word: some PostgreSQL versions leave out a comment before it. */
const markOwn = (sql: string) => sql.replace(/^((?:\s|\/\*[\s\S]*?\*\/|--.*\n)*\w+)/, `$1 ${OWN_QUERY}`);

/**
 * Runs one statement in a read-only transaction, so Postgres itself refuses writes.
 *
 * `simple: false` selects the protocol that accepts a single statement. Without it,
 * text such as "SELECT 1; COMMIT; DELETE ..." could leave the transaction.
 * `prepare: false` keeps the statement unnamed, which PgBouncer requires.
 */
export function queryReadOnly<T>(client: postgres.Sql, sql: string): Promise<T> {
  // `simple` is missing from the driver's types
  const options = { simple: false, prepare: false } as postgres.UnsafeQueryOptions;
  return client.begin("read only", (tx) => tx.unsafe(markOwn(sql), [], options)) as Promise<T>;
}

export interface SafeQueryOptions {
  /** Query timeout in milliseconds. Default: 10000 */
  timeoutMs?: number;
  /** Whether to use the shared client pool (default: true). Set false for one-off isolated clients */
  usePool?: boolean;
}

/**
 * Executes a read-only query against a customer database using the managed pool
 * or an ephemeral connection, with strict timeout and read-only enforcement.
 */
export async function safeQuery<T extends postgres.MaybeRow[]>(
  connectionString: string,
  sql: string,
  options: SafeQueryOptions = {}
): Promise<T> {
  assertReadOnly(sql);

  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const usePool = options.usePool ?? true;

  const client = usePool
    ? globalClientPool.getClient(connectionString)
    : postgres(connectionString, {
        max: 1,
        idle_timeout: 5,
        connect_timeout: 10,
        connection: {
          application_name: "pgvitals_collector",
        },
      });

  let timer: NodeJS.Timeout | null = null;

  try {
    const queryPromise = queryReadOnly<T>(client, sql);
    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error(`Query timed out after ${timeoutMs}ms`));
      }, timeoutMs);
    });

    const result = await Promise.race([queryPromise, timeoutPromise]);
    return result;
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
    if (!usePool) {
      await client.end({ timeout: 5 });
    }
  }
}

