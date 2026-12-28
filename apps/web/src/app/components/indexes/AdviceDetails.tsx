"use client";

import { useQuery } from "@tanstack/react-query";
import { getQueryDetail, type IndexRecommendation } from "../../lib/api";
import { formatBytes, formatDay } from "../../lib/format";
import { ADVICE, tableName, toSql } from "../../lib/indexAdvice";
import { formatSql } from "../../lib/queries";
import { Button, LinkButton } from "../ui/Button";
import CodeBlock from "../ui/CodeBlock";
import DetailsPanel, { Numbers } from "../ui/DetailsPanel";
import IndexTest from "../ui/IndexTest";
import Switch from "../ui/Switch";
import layout from "../ui/layout.module.css";
import { ErrorNote, Loading } from "../ui/states";
import styles from "./Indexes.module.css";

const count = (n: number | undefined) => (n === undefined ? null : n.toLocaleString());
const bytes = (n: number | undefined) => (n === undefined ? null : formatBytes(n));

/** One piece of advice: why, what to run, and what to check before. */
export default function AdviceDetails({ dbId, advice, bloat, concurrently, onConcurrently, onDismiss, busy, onClose }: {
  dbId: string;
  advice: IndexRecommendation;
  /** The same index is also bloated. */
  bloat?: IndexRecommendation;
  concurrently: boolean;
  onConcurrently: (on: boolean) => void;
  /** Not given to members, who can't. */
  onDismiss?: () => void;
  busy: boolean;
  onClose: () => void;
}) {
  const { recommendationType: type, metadata: m, suggestedDdl: ddl } = advice;
  const query = useQuery({
    queryKey: ["plan-query", dbId, m.queryid],
    queryFn: async () => (await getQueryDetail(dbId, m.queryid!)).query,
    enabled: type === "missing" && !!m.queryid,
  });
  const drops = type === "unused" || type === "redundant";

  return (
    <DetailsPanel title={ADVICE[type].label} onClose={onClose}>
      <h3 className={layout.headline}>{advice.indexName ?? tableName(advice)}</h3>
      <p>{advice.reason} {ADVICE[type].why}</p>
      {bloat && (
        <p>
          It is also bloated: about {formatBytes(bloat.metadata.bloat_bytes ?? 0)} of it is empty. {type === "invalid" ? "Building it again" : "Dropping it"} solves that too.
          {type !== "invalid" && " If you keep it, dismiss this, and the advice to build it again appears."}
        </p>
      )}
      <Numbers
        items={[
          ["Table", advice.indexName ? tableName(advice) : null],
          ["Index size", bytes(m.index_size_bytes)],
          ["Empty space", bytes(m.bloat_bytes ?? bloat?.metadata.bloat_bytes)],
          ["Table size", bytes(m.table_size_bytes)],
          ["Rows", count(m.n_live_tup)],
          ["Read in full", m.seq_scan === undefined ? null : `${m.seq_scan.toLocaleString()} times`],
          ["Read by index", m.idx_scan === undefined ? null : `${m.idx_scan.toLocaleString()} times`],
          ["Times used", count(m.scans)],
          ["Counted since", m.stats_since ? formatDay(m.stats_since) : null],
          ["Found on", m.first_seen ? formatDay(m.first_seen) : null],
        ]}
      />

      {m.indexdef && (
        <section>
          <h3>{m.covering_indexdef ? "Both indexes" : "The index"}</h3>
          <pre className={styles.definition}>{[m.indexdef, m.covering_indexdef].filter(Boolean).join("\n")}</pre>
        </section>
      )}

      {drops && (
        <section>
          <h3>Check before you drop it</h3>
          <ul className={layout.tips}>
            {type === "unused" && <li>It wasn&apos;t used on this server since {m.stats_since ? formatDay(m.stats_since) : "its statistics began"}. A report that runs once a month or a year may still need it.</li>}
            {type === "unused" && m.has_replicas && <li><strong>This database has replicas, and they count their own use.</strong> Look at pg_stat_user_indexes there too.</li>}
            {type === "redundant" && <li>{m.covering_index_name} stays, and answers the same queries.</li>}
            <li>Keep its definition above, so you can create it again.</li>
          </ul>
        </section>
      )}

      {ddl ? (
        <section>
          <h3>{ADVICE[type].action}</h3>
          <CodeBlock code={toSql(ddl, concurrently)} />
          <label className={styles.option}>
            <Switch label="Without blocking writes" checked={concurrently} onChange={onConcurrently} />
            <span>{concurrently ? "CONCURRENTLY: takes longer, but writes go on. Not possible inside a transaction." : "Faster, but writes to the table wait until it is done."}</span>
          </label>
          {m.drop_sql && <><p>Or drop it, if you don&apos;t need it any more:</p><CodeBlock code={toSql(m.drop_sql, concurrently)} /></>}
        </section>
      ) : (
        <p>Which columns depends on the queries. Look at those that use this table, and get an index for the slowest.</p>
      )}

      {query.error && <ErrorNote onRetry={() => query.refetch()}>Couldn&apos;t load the query it is for. {query.error.message}</ErrorNote>}
      {query.isLoading && <Loading label="Loading the query" />}
      {query.data && ddl && (
        <section>
          <h3>A query that needs it</h3>
          <CodeBlock code={formatSql(query.data.queryText)} />
          <div className={styles.test}><IndexTest dbId={dbId} queryText={query.data.queryText} start={toSql(ddl, false)} /></div>
        </section>
      )}

      <div className={layout.actions}>
        {type === "missing" && (
          <LinkButton href={`/databases/${dbId}/queries?${m.queryid ? `query=${m.queryid}` : `search=${encodeURIComponent(advice.tableName)}`}`}>
            {m.queryid ? "Open the query" : "Queries of this table"}
          </LinkButton>
        )}
        {onDismiss && <Button disabled={busy} onClick={onDismiss}>{advice.dismissed ? "Restore" : "Dismiss"}</Button>}
      </div>
    </DetailsPanel>
  );
}
