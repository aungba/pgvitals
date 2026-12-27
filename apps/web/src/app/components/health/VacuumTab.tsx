"use client";

import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { useState } from "react";
import { getTableXids, type Autovacuum, type HealthTable } from "../../lib/api";
import { NONE, formatAge, formatBytes, formatDuration, formatNumber, plural } from "../../lib/format";
import { formatXids, isBloated, shortName, sqlName, tableKey, vacuumSql, vacuumTone, xidTone } from "../../lib/health";
import { usePageParams } from "../../lib/usePageParams";
import { Button } from "../ui/Button";
import CodeBlock from "../ui/CodeBlock";
import DetailsPanel, { Numbers } from "../ui/DetailsPanel";
import { Panel, Row } from "../ui/Panel";
import Table from "../ui/Table";
import Tag from "../ui/Tag";
import layout from "../ui/layout.module.css";
import { Empty, ErrorNote, Loading } from "../ui/states";
import { useSort } from "../ui/useSort";
import styles from "./Health.module.css";

const FEW = 20;
const ago = (at: string | null) => (at ? `${formatAge(Date.now() - Date.parse(at))} ago` : "Never");
const newest = (a: string | null, b: string | null) => (a && b ? (a > b ? a : b) : (a ?? b));
const lastVacuum = (t: HealthTable) => newest(t.lastVacuum, t.lastAutovacuum);
const percent = (n: number | null) => (n === null ? NONE : `${n.toFixed(1)}%`);
/** Enough updates to say something about them. */
const fewHot = (t: HealthTable) => (t.nUpd ?? 0) >= 1000 && t.hotUpdateRatio !== null && t.hotUpdateRatio < 50;

/** Dead rows per table, what autovacuum does about them, and the oldest transaction IDs. */
export default function VacuumTab({
  dbId,
  tables,
  autovacuum,
}: {
  dbId: string;
  tables: UseQueryResult<{ tables: HealthTable[]; capturedAt: string | null }>;
  autovacuum: UseQueryResult<Autovacuum>;
}) {
  const { params, change } = usePageParams();
  const [search, setSearch] = useState(params.get("search") ?? "");
  const [all, setAll] = useState(false);
  const { sorted, header } = useSort<HealthTable, "name" | "dead" | "ratio" | "live" | "hot" | "size" | "bloat" | "vacuum">({
    name: shortName, dead: (t) => t.nDeadTup, ratio: (t) => t.deadTupRatio, live: (t) => t.nLiveTup, hot: (t) => t.hotUpdateRatio,
    size: (t) => t.totalSizeBytes, bloat: (t) => t.estimatedBloatBytes, vacuum: (t) => (lastVacuum(t) ? Date.parse(lastVacuum(t)!) : null),
  }, "dead");

  const known = tables.data?.tables ?? [];
  const rows = sorted(known.filter((t) => tableKey(t).toLowerCase().includes(search.trim().toLowerCase())));
  const chosen = params.get("table");
  const selected = known.find((t) => tableKey(t) === chosen);

  return (
    <>
      <div className={layout.split} data-open={!!selected || undefined}>
        <Panel
          title="Dead rows by table"
          flush
          aside={
            <div className={layout.find}>
              {known.length > 0 && plural(rows.length, "table")}
              <input type="search" placeholder="Search tables" aria-label="Search tables" value={search} onChange={(e) => setSearch(e.target.value)} />
            </div>
          }
        >
          {tables.error ? (
            <ErrorNote onRetry={() => tables.refetch()}>Couldn&apos;t load the tables. {tables.error.message}</ErrorNote>
          ) : !tables.data ? (
            <Loading label="Loading the tables" lines={5} />
          ) : rows.length === 0 ? (
            <Empty>{known.length ? "No table matches your search." : tables.data.capturedAt ? "This database has no tables." : "Waiting for the first check, about 5 minutes."}</Empty>
          ) : (
            <Table label="Dead rows by table" minWidth={selected ? 480 : 760}>
              <thead>
                <tr>
                  {header("name", "Table", "text")}
                  {header("dead", "Dead rows")}
                  {header("ratio", "Dead")}
                  {!selected && header("live", "Live rows")}
                  {!selected && header("hot", "HOT updates")}
                  {header("size", "Size")}
                  {!selected && header("bloat", "Empty, about")}
                  {header("vacuum", "Last vacuum", "time")}
                </tr>
              </thead>
              <tbody>
                {(all ? rows : rows.slice(0, FEW)).map((t) => {
                  const key = tableKey(t);
                  const tone = vacuumTone(t);
                  return (
                    <tr key={key} className={layout.pick} data-open={key === chosen || undefined} onClick={() => change({ table: key === chosen ? null : key })}>
                      <th scope="row" data-code style={{ width: selected ? "45%" : "30%" }}><button type="button" aria-expanded={key === chosen}>{shortName(t)}</button></th>
                      <td data-num>{formatNumber(t.nDeadTup)}</td>
                      <td data-num>{tone ? <Tag tone={tone}>{percent(t.deadTupRatio)}</Tag> : percent(t.deadTupRatio)}</td>
                      {!selected && <td data-num>{formatNumber(t.nLiveTup)}</td>}
                      {!selected && <td data-num>{percent(t.hotUpdateRatio)}</td>}
                      <td data-num>{formatBytes(t.totalSizeBytes)}</td>
                      {!selected && <td data-num>{t.estimatedBloatBytes === null ? NONE : formatBytes(t.estimatedBloatBytes)}</td>}
                      <td className={layout.time}>{ago(lastVacuum(t))}</td>
                    </tr>
                  );
                })}
              </tbody>
            </Table>
          )}
          {!all && rows.length > FEW && <div className={layout.rest}><Button onClick={() => setAll(true)}>Show all {rows.length}</Button></div>}
        </Panel>
        {selected && <TableDetails key={chosen} table={selected} onClose={() => change({ table: null })} />}
      </div>
      <Row>
        <Workers autovacuum={autovacuum} />
        <OldestXids dbId={dbId} />
      </Row>
    </>
  );
}

function TableDetails({ table: t, onClose }: { table: HealthTable; onClose: () => void }) {
  const tone = vacuumTone(t);
  return (
    <DetailsPanel title={shortName(t)} onClose={onClose}>
      <h3 className={layout.headline}>
        {tone ? `${t.deadTupRatio.toFixed(0)}% of its rows are dead` : isBloated(t) ? `About ${formatBytes(t.estimatedBloatBytes!)} of it is empty` : "Needs no vacuum now"}
      </h3>
      <Numbers
        items={[
          ["Dead rows", formatNumber(t.nDeadTup), !!tone],
          ["Live rows", formatNumber(t.nLiveTup)],
          ["Table", formatBytes(t.tableSizeBytes)],
          ["With indexes", formatBytes(t.totalSizeBytes)],
          ["Empty space, about", t.estimatedBloatBytes === null ? null : `${formatBytes(t.estimatedBloatBytes)}, ${t.estimatedBloatPct!.toFixed(0)}%`, isBloated(t)],
          ["Table cache hit", t.cacheHitRatio === null ? null : percent(t.cacheHitRatio)],
          ["Index cache hit", t.idxCacheHitRatio === null ? null : percent(t.idxCacheHitRatio)],
          ["Full scans", formatNumber(t.seqScan)],
          ["Index scans", formatNumber(t.idxScan)],
          ["HOT updates", t.hotUpdateRatio === null ? null : `${formatNumber(t.nHotUpd ?? 0)} of ${formatNumber(t.nUpd ?? 0)}`, fewHot(t)],
        ]}
      />
      <section>
        <h3>Vacuum and analyze</h3>
        <Numbers
          items={[
            ["Autovacuum", ago(t.lastAutovacuum)],
            ["By hand", ago(t.lastVacuum)],
            ["Autoanalyze", ago(t.lastAutoanalyze)],
            ["Analyze by hand", ago(t.lastAnalyze)],
            ["Vacuums so far", `${formatNumber(t.autovacuumCount + t.vacuumCount)}, ${formatNumber(t.vacuumCount)} by hand`],
          ]}
        />
      </section>
      <section>
        <h3>{tone ? "Remove the dead rows now" : "Vacuum it by hand"}</h3>
        <CodeBlock code={vacuumSql(t)} />
        <p>Reads and writes go on meanwhile. It can&apos;t run inside a transaction.</p>
      </section>
      {tone && (
        <section>
          <h3>Let autovacuum start earlier</h3>
          <CodeBlock code={`ALTER TABLE ${sqlName(t)}\n  SET (autovacuum_vacuum_scale_factor = 0.02);`} />
          <p>It then starts at 2% dead rows, instead of 20%. If dead rows stay after a vacuum, an old open transaction or a replication slot still needs them.</p>
        </section>
      )}
      {isBloated(t) && (
        <section>
          <h3>Give the space back to the disk</h3>
          <CodeBlock code={`VACUUM (FULL, ANALYZE) ${sqlName(t)};`} />
          <p>This blocks all reads and writes of the table until it is done, and needs space for a second copy. The extension pg_repack does it without blocking.</p>
        </section>
      )}
      {fewHot(t) && (
        <section>
          <h3>Make updates cheaper</h3>
          <CodeBlock code={`ALTER TABLE ${sqlName(t)} SET (fillfactor = 90);`} />
          <p>Few updates are &quot;HOT&quot;, so most also change every index. Free space in each page helps, unless the updated columns are in an index. It applies to new pages only.</p>
        </section>
      )}
    </DetailsPanel>
  );
}

function Workers({ autovacuum }: { autovacuum: UseQueryResult<Autovacuum> }) {
  const { data, error } = autovacuum;
  return (
    <Panel
      title="Autovacuum"
      id="autovacuum"
      flush
      width={420}
      aside={data && (data.running ? `${data.running.length} of ${plural(data.maxWorkers, "worker")} busy` : `${plural(data.maxWorkers, "worker")} at most`)}
    >
      {error ? (
        <ErrorNote onRetry={() => autovacuum.refetch()}>Couldn&apos;t load autovacuum. {error.message}</ErrorNote>
      ) : !data ? (
        <Loading label="Loading autovacuum" />
      ) : (
        <>
          <div className={styles.block}>
            {!data.enabled && <p><Tag tone="critical">Off</Tag> No table is vacuumed by itself, except to save transaction IDs.</p>}
            {data.running === null ? (
              <p className={styles.muted}>The monitoring user can&apos;t see the workers. Grant it the role pg_monitor.</p>
            ) : data.running.length > 0 ? (
              <ul>{data.running.map((r) => <li key={r.task}>{r.task}, for {formatDuration(r.seconds)}</li>)}</ul>
            ) : (
              <p className={styles.muted}>No worker is running now.</p>
            )}
          </div>
          {data.waiting.length === 0 ? (
            <Empty>No table has reached the number of dead rows at which autovacuum starts.</Empty>
          ) : (
            <Table label="Tables waiting for autovacuum" minWidth={400}>
              <thead><tr><th scope="col">Waiting table</th><th scope="col" data-num>Dead rows</th><th scope="col" data-num>Starts at</th><th scope="col">Last vacuum</th></tr></thead>
              <tbody>
                {data.waiting.map((t) => (
                  <tr key={tableKey(t)}>
                    <th scope="row" data-code>{shortName(t)} {t.disabled && <Tag tone="warning">Autovacuum off</Tag>}</th>
                    <td data-num>{formatNumber(t.deadTuples)}</td>
                    <td data-num>{formatNumber(Math.round(t.startsAt))}</td>
                    <td className={layout.time}>{ago(t.lastVacuum)}</td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </>
      )}
    </Panel>
  );
}

function OldestXids({ dbId }: { dbId: string }) {
  const [all, setAll] = useState(false);
  const { data, error, refetch } = useQuery({ queryKey: ["table-xids", dbId], queryFn: () => getTableXids(dbId), refetchInterval: 5 * 60_000 });
  const rows = data?.tables ?? [];
  // The list starts with the oldest
  const old = data && rows[0] && xidTone(rows[0].xidAge, data.freezeMaxAge) ? rows[0] : null;
  return (
    <Panel title="Oldest transaction IDs" id="oldest" flush width={420} aside="PostgreSQL stops writing at 2.1 billion">
      {error ? (
        <ErrorNote onRetry={() => refetch()}>Couldn&apos;t load the transaction IDs. {error.message}</ErrorNote>
      ) : !data ? (
        <Loading label="Loading the transaction IDs" />
      ) : rows.length === 0 ? (
        <Empty>This database has no tables.</Empty>
      ) : (
        <>
          {data.freezeMaxAge !== null && (
            <p className={`${styles.block} ${styles.muted}`}>Autovacuum renews a table by itself at {formatXids(data.freezeMaxAge)}, so ages up to there are normal.</p>
          )}
          <Table label="Oldest transaction IDs" minWidth={400}>
            <thead><tr><th scope="col">Table</th><th scope="col" data-num>Age</th><th scope="col" data-num>Used</th><th scope="col" data-num>Size</th><th scope="col">Last vacuum</th></tr></thead>
            <tbody>
              {(all ? rows : rows.slice(0, 8)).map((t) => {
                const tone = xidTone(t.xidAge, data.freezeMaxAge);
                return (
                  <tr key={tableKey(t)}>
                    <th scope="row" data-code>{shortName(t)}</th>
                    <td data-num>{formatXids(t.xidAge)}</td>
                    <td data-num>{tone ? <Tag tone={tone}>{percent(t.xidPercent)}</Tag> : percent(t.xidPercent)}</td>
                    <td data-num>{formatBytes(t.tableSize)}</td>
                    <td className={layout.time}>{ago(t.lastVacuum)}</td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
          {old && (
            <div className={styles.block}>
              <h3>Renew the oldest table now</h3>
              <CodeBlock code={`VACUUM (FREEZE, ANALYZE) ${sqlName(old)};`} />
              <p className={styles.muted}>Autovacuum should have done this. If the age stays, a long transaction, a prepared transaction or a replication slot holds it back.</p>
            </div>
          )}
          {!all && rows.length > 8 && <div className={layout.rest}><Button onClick={() => setAll(true)}>Show all {rows.length}</Button></div>}
        </>
      )}
    </Panel>
  );
}
