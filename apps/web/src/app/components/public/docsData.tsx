import type { ReactNode } from "react";
import SetupScript from "../connect/SetupScript";
import CodeBlock from "../ui/CodeBlock";
import Table from "../ui/Table";
import prose from "./Prose.module.css";

export interface DocSection {
  id: string;
  category: "Getting Started" | "Core Observability" | "Integrations & Settings";
  title: string;
  keywords: string;
  content: ReactNode;
}

export const docCategories = [
  "Getting Started",
  "Core Observability",
  "Integrations & Settings",
] as const;

export const docSections: DocSection[] = [
  {
    id: "onboarding",
    category: "Getting Started",
    title: "Adding a database",
    keywords: "onboarding registration setup connect install role permission agentless read-only uri credentials rds aurora cloudsql azure digitalocean supabase neon firewall",
    content: (
      <>
        <h2>Adding a database</h2>
        <p>
          PG Vitals connects to your database with its own PostgreSQL user and reads its statistics. You install nothing on the server. It needs PostgreSQL 13 or newer, on RDS, Azure, DigitalOcean, another provider or your own server.
        </p>

        <h3>1. Prepare access</h3>
        <p>Run this as an administrator, in the database to monitor:</p>
        <div data-block><SetupScript /></div>
        <p>
          <code>pg_stat_statements</code> must also be in <code>shared_preload_libraries</code>, which needs a restart. Managed databases have a setting for it, and many have it on already.
        </p>

        <h3>2. Let PG Vitals through the firewall</h3>
        <ul>
          <li><strong>AWS RDS and Aurora</strong>: a rule for the port in the security group of the database.</li>
          <li><strong>Azure</strong>: a firewall rule under Networking.</li>
          <li><strong>DigitalOcean</strong>: a trusted source.</li>
          <li><strong>Google Cloud SQL</strong>: an authorized network.</li>
          <li><strong>Supabase and Neon</strong>: use the address of the direct connection, with <code>sslmode=require</code>.</li>
        </ul>

        <h3>3. Connect</h3>
        <ol>
          <li>On All databases, click <strong>Add database</strong>. Owners and admins can do this.</li>
          <li>
            Enter a name, the environment and the address:
            <div data-block><CodeBlock code="postgresql://pgvitals_monitor:your_password@db.example.com:5432/your_database?sslmode=require" copyLabel="Copy" /></div>
          </li>
          <li>Click <strong>Test the connection</strong>. You see the version, the connection limit and what works with this user, with the SQL for what doesn&apos;t.</li>
          <li>Click <strong>Add database</strong>. The first numbers appear within seconds, and those of queries after two checks, about 10 minutes.</li>
        </ol>
      </>
    ),
  },

  {
    id: "live-sessions",
    category: "Core Observability",
    title: "Now and the past",
    keywords: "live sessions lock trees blocking replay time travel connection gauge active idle in transaction terminate pid blocker now moment",
    content: (
      <>
        <h2>Now, and any moment before</h2>
        <p>
          Located at <code>/databases/[id]</code>. PG Vitals checks connections and sessions every 10 seconds. The page starts with what is wrong: what it saw, where, why, and the SQL that helps.
        </p>

        <h3>What the page shows</h3>
        <Table label="What the page shows" minWidth={480}>
          <thead>
            <tr><th scope="col">Part</th><th scope="col">Meaning</th></tr>
          </thead>
          <tbody>
            <tr><td><strong>Connections</strong></td><td>All connections to the server, compared with <code>max_connections</code>. PG Vitals warns from 80%.</td></tr>
            <tr><td><strong>Sessions that wait</strong></td><td>A tree with the session that blocks the others on top, and below it everything that waits for it.</td></tr>
            <tr><td><strong>Who holds the connections</strong></td><td>Grouped by service, user or client, with how many are active, idle or have an open transaction.</td></tr>
            <tr><td><strong>Sessions</strong></td><td>First those worth a look: stuck, blocked or running for long. Open one for its full statement.</td></tr>
          </tbody>
        </Table>

        <h3>When sessions block each other</h3>
        <ol>
          <li>Look at the top of the tree. Often it is a transaction that was left open: it does nothing, but keeps its locks.</li>
          <li>Check its service and last statement, to know what you would stop.</li>
          <li>
            Copy the SQL and run it yourself. It ends the session and undoes what it hasn&apos;t committed:
            <div data-block><CodeBlock code="SELECT pg_terminate_backend(4211);" /></div>
          </li>
          <li>Then make the service always commit or roll back. PostgreSQL can also end such transactions itself, with <code>idle_in_transaction_session_timeout</code>.</li>
        </ol>

        <h3>Going back in time</h3>
        <ol>
          <li>The time bar on top shows the connections of the last hours or days, with a mark for each alert.</li>
          <li>Click the bars, or a mark. The whole page then shows that moment: the problem, the tree and the sessions.</li>
          <li>The moment is part of the address, so you can send the link to a colleague.</li>
          <li>Return to live before you run any SQL: the session may be gone by now.</li>
        </ol>
      </>
    ),
  },

  {
    id: "query-performance",
    category: "Core Observability",
    title: "Queries",
    keywords: "queries query performance latency pg_stat_statements io disk temp blks work_mem slow queries explain covering index compare yesterday",
    content: (
      <>
        <h2>Queries</h2>
        <p>
          Located at <code>/databases/[id]/queries</code>. Every 5 minutes PG Vitals reads <code>pg_stat_statements</code> and keeps what changed, so you can see a period instead of the total since the server started. PostgreSQL counts a query when it finishes.
        </p>

        <h3>Finding what got slower</h3>
        <ol>
          <li>Choose a period, or <strong>Custom</strong> for exact times. From an alert, <strong>Queries at this time</strong> opens the right one.</li>
          <li>Choose what to compare it with: just before, the same time yesterday, or last week.</li>
          <li>Look at <strong>Change</strong>. <strong>Slower</strong> means that the average time rose by 30% or more. <strong>More calls</strong> and <strong>New</strong> point to the application instead.</li>
          <li>Sort by <strong>Added/min</strong> for the queries that put the most new work on the database.</li>
        </ol>

        <h3>The columns</h3>
        <ul>
          <li><strong>Database time</strong>: the share of all time that PostgreSQL spent on queries. Start with the largest.</li>
          <li><strong>Calls/min</strong> and <strong>Average time</strong>: a fast query that runs very often can cost more than a slow one.</li>
          <li><strong>Disk spill</strong>: data that didn&apos;t fit into <code>work_mem</code> and was written to disk. You find it in the details, and can sort by it.</li>
        </ul>

        <h3>Making a query faster</h3>
        <ol>
          <li>Open the query for its SQL, numbers and course over the period.</li>
          <li>Save its plan, and look for a large table that is read in full.</li>
          <li>If PG Vitals suggests an index, <strong>Test an index</strong> compares the estimated cost with and without it. This needs the extension HypoPG, and creates nothing.</li>
          <li>
            Create the index without stopping writes:
            <div data-block><CodeBlock code={`CREATE INDEX CONCURRENTLY idx_orders_customer_id\nON "public"."orders" (customer_id);`} /></div>
          </li>
        </ol>
        <p>
          To see how long queries wait for the disk, turn on <code>track_io_timing</code> in the settings of your server.
        </p>
      </>
    ),
  },

  {
    id: "index-advisor",
    category: "Core Observability",
    title: "Index advice",
    keywords: "index advisor hypopg simulation missing indexes unused indexes invalid redundant bloat reindex concurrently zero downtime",
    content: (
      <>
        <h2>Index advice</h2>
        <p>
          Located at <code>/databases/[id]/indexes</code>. Every 5 minutes PG Vitals looks for indexes that cost more than they help, and for tables that need one.
        </p>

        <h3>The five kinds of advice</h3>
        <ul>
          <li><strong>Missing</strong>: a large table is often read in full, and a recorded query shows which index would help.</li>
          <li><strong>Unused</strong>: nothing read the index since the statistics were reset. If you have replicas, check them too: their reads aren&apos;t counted here.</li>
          <li><strong>Redundant</strong>: another index does everything this one does. Indexes with another order, condition or type are left alone.</li>
          <li><strong>Invalid</strong>: a <code>CREATE INDEX CONCURRENTLY</code> failed and left it behind.</li>
          <li><strong>Bloated</strong>: over 30% and over 10 MB of the index is probably empty. Not shown while other advice for the same index is open, because following that solves both.</li>
        </ul>
        <p>The largest gain is first. Advice with a low impact is folded behind one line, and the numbers above the table show only one kind.</p>

        <h3>Following the advice</h3>
        <ol>
          <li>Open a row to see the reason and the SQL. Search and filters are kept in the address, so you can share the view.</li>
          <li>For a missing index, click <strong>Run the test</strong>. The <code>hypopg</code> extension compares the estimated cost of the query with and without the index, and creates nothing.</li>
          <li>Run the SQL yourself, then click <strong>Check now</strong>. Advice that you followed is gone.</li>
          <li>Dismiss what doesn&apos;t fit. It stays dismissed until you bring it back.</li>
        </ol>

        <div data-block><CodeBlock code={`-- Create an index while writes go on
CREATE INDEX CONCURRENTLY idx_users_org_id ON "public"."users" (org_id);

-- Remove one that nothing needs
DROP INDEX CONCURRENTLY "public"."idx_legacy_unused";

-- Rebuild a bloated one
REINDEX INDEX CONCURRENTLY "public"."idx_orders_created_at";`} /></div>

        <div className={prose.note} data-tone="warning"><strong>Important:</strong> without <code>CONCURRENTLY</code>, <code>CREATE INDEX</code> stops all writes to the table until it is done.</div>
      </>
    ),
  },

  {
    id: "plan-regression",
    category: "Core Observability",
    title: "Query plans",
    keywords: "explain plan visualizer regression diff execution plan cost surge scan nested loop analyze tree capture paste ai advice",
    content: (
      <>
        <h2>Query plans</h2>
        <p>
          Located at <code>/databases/[id]/plans</code>. PG Vitals saves the plans of your busiest queries every 5 minutes, and tells you when PostgreSQL switches to a worse one.
        </p>

        <h3>When a plan gets worse</h3>
        <ul>
          <li><strong>Cost</strong>: the estimated cost rises by 30% (warning) or 100% (critical). If the plan itself is the same, only when the query also got slower.</li>
          <li><strong>Index no longer used</strong>: a table that was read through an index is now read in full.</li>
          <li><strong>Joins</strong>: a hash or merge join becomes a nested loop over many rows.</li>
        </ul>

        <h3>Reading a plan</h3>
        <ol>
          <li>Choose a query on the left. If its plan got worse, the page compares it with the last good one and gives the SQL that helps.</li>
          <li><strong>What changed</strong> compares any two saved plans: how each table is read, the index, rows and cost.</li>
          <li><strong>Tree</strong> and <strong>List</strong> show each step with its own cost, so the expensive one stands out.</li>
          <li><strong>Save a plan now</strong> runs <code>EXPLAIN</code>, never the query itself. For a query with <code>$1</code>, type real values; otherwise PG Vitals makes some up and says so.</li>
          <li><strong>Paste a plan</strong> shows the output of <code>EXPLAIN (FORMAT JSON)</code>. It stays in your browser.</li>
        </ol>

        <h3>Advice for a query</h3>
        <p>
          <strong>Get advice</strong>, here and on the Queries page, explains a query and suggests changes. If an AI is set up on your server, the page names it, and sends the SQL and the plan only when you press the button. The built-in rules work without it.
        </p>

        <h3>After a large import or delete</h3>
        <p>PostgreSQL then often chooses plans from old statistics. Refresh them:</p>

        <div data-block><CodeBlock code={`ANALYZE "public"."orders";

-- Optional: more detail for a column with very uneven values
ALTER TABLE "public"."orders" ALTER COLUMN customer_id SET STATISTICS 500;
ANALYZE "public"."orders";`} /></div>
      </>
    ),
  },

  {
    id: "vacuum-health",
    category: "Core Observability",
    title: "Vacuum & Storage",
    keywords: "vacuum health bloat storage dead tuples rows xid wraparound transaction id hot heap only tuple checkpoint wal archiving growth",
    content: (
      <>
        <h2>Vacuum & Storage</h2>
        <p>
          Located at <code>/databases/[id]/health</code>. The page starts with <strong>What needs attention</strong>, the most serious first, with a link to the details. If a part couldn&apos;t be checked, the list says which.
        </p>

        <h3>When PG Vitals warns</h3>
        <Table label="When PG Vitals warns" minWidth={480}>
            <thead>
              <tr>
                <th scope="col">What</th>
                <th scope="col">From</th>
                <th scope="col">Why it matters</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td><strong>Dead rows</strong></td>
                <td>20% of a table, and 1,000 rows</td>
                <td>They take space and slow down scans. Days since the last vacuum don&apos;t matter: a table that nobody changes needs none.</td>
              </tr>
              <tr>
                <td><strong>Empty space</strong></td>
                <td>50% of a table, and 1 GB</td>
                <td>An estimate from the average row size. A normal vacuum reuses this space but doesn&apos;t give it back to the disk.</td>
              </tr>
              <tr>
                <td><strong>Transaction IDs</strong></td>
                <td>500 million</td>
                <td>PostgreSQL stops writing at 2.1 billion. Autovacuum normally renews a table at 200 million, so ages up to there are normal.</td>
              </tr>
              <tr>
                <td><strong>Early checkpoints</strong></td>
                <td>Over half of them in 24 hours</td>
                <td>The WAL reached <code>max_wal_size</code> before the time was up. Early checkpoints write more to disk.</td>
              </tr>
              <tr>
                <td><strong>WAL archiving</strong></td>
                <td>The newest attempt failed</td>
                <td>Backups to a point in time miss this part, and WAL stays on disk.</td>
              </tr>
              <tr>
                <td><strong>Cache hit</strong></td>
                <td>Below 90%</td>
                <td>Many reads come from disk. 99% is usual for web applications.</td>
              </tr>
            </tbody>
          </Table>

        <h3>Cleaning up a table</h3>
        <ol>
          <li>Open the table from the list, or in <strong>Dead rows by table</strong>.</li>
          <li>
            Copy the SQL. Reads and writes go on while it runs:
            <div data-block><CodeBlock code={`VACUUM (ANALYZE) "public"."orders";`} /></div>
          </li>
          <li>
            To make autovacuum start earlier for this table, at 2% dead rows instead of 20%:
            <div data-block><CodeBlock code={`ALTER TABLE "public"."orders" SET (autovacuum_vacuum_scale_factor = 0.02);`} /></div>
          </li>
        </ol>
        <div className={prose.note} data-tone="warning"><strong>VACUUM FULL blocks the table:</strong> it gives empty space back to the disk, but nobody can read or write the table until it is done. The extension <code>pg_repack</code> does it without blocking.</div>

        <h3>Storage</h3>
        <p>
          The <strong>Storage</strong> tab shows the size of each table and its indexes, how much it grew per day over the last 7 days, and how much of it is read from memory. PG Vitals can&apos;t see how large the disk is, so it doesn&apos;t say when it will be full.
        </p>
      </>
    ),
  },

  {
    id: "autovacuum-sentinel",
    category: "Core Observability",
    title: "Autovacuum",
    keywords: "autovacuum starvation worker contention max workers vacuum cost limit waiting tables",
    content: (
      <>
        <h2>Autovacuum</h2>
        <p>
          Located at <code>/databases/[id]/health</code>, on the <strong>Vacuum</strong> tab. Autovacuum removes dead rows in the background. If its workers are always busy, tables have to wait and grow.
        </p>
        <ul>
          <li><strong>Workers</strong>: how many are busy, with which table, and for how long. The monitoring user needs the role <code>pg_monitor</code> to see them.</li>
          <li><strong>Waiting tables</strong>: those with more dead rows than the limit at which autovacuum starts. It is 50 rows plus 20% of the table, unless the server or the table has its own settings.</li>
        </ul>

        <h3>If tables keep waiting</h3>
        <ol>
          <li>
            Let one large table be cleaned faster:
            <div data-block><CodeBlock code={`ALTER TABLE "public"."audit_logs" SET (autovacuum_vacuum_cost_limit = 2000, autovacuum_vacuum_scale_factor = 0.05);`} /></div>
          </li>
          <li>
            If many tables wait, allow more work at once. <code>autovacuum_max_workers</code> needs a restart before PostgreSQL 18:
            <div data-block><CodeBlock code={`autovacuum_max_workers = 6\nautovacuum_vacuum_cost_limit = 1000`} copyLabel="Copy" /></div>
          </li>
        </ol>
      </>
    ),
  },

  {
    id: "replication-sentinel",
    category: "Core Observability",
    title: "Replication & Slots",
    keywords: "replication lag streaming replica replication slot wal retention byte lag lost slot drop slot cdc debezium",
    content: (
      <>
        <h2>Replication & Slots</h2>
        <p>
          Located at <code>/databases/[id]/health?tab=replication</code>. Shows the replicas and replication slots that the last check found, and how far each replica was behind in the last 24 hours.
        </p>

        <h3>Why slots are dangerous</h3>
        <p>
          A replication slot makes PostgreSQL keep its WAL until a replica or consumer, such as Debezium, has read it. If that reader is gone and the slot stays, WAL grows until the disk is full and the database stops.
        </p>

        <h3>When PG Vitals warns</h3>
        <ul>
          <li><strong>A replica</strong> is 30 seconds or more behind, or isn&apos;t streaming.</li>
          <li><strong>A slot</strong> has no reader, or keeps 250 MB or more.</li>
          <li><strong>A slot lost WAL</strong>: PostgreSQL removed WAL it needs, because of <code>max_slot_wal_keep_size</code>. Its reader has to be set up again.</li>
        </ul>

        <h3>Dropping a slot</h3>
        <ol>
          <li>Open the slot. Only one without a reader can be dropped.</li>
          <li>Make sure that its replica or consumer is never needed again. If it is only stopped, start it instead.</li>
          <li>
            Copy the SQL. This can&apos;t be undone:
            <div data-block><CodeBlock code={`SELECT pg_drop_replication_slot('debezium_orders_slot');`} /></div>
          </li>
        </ol>
      </>
    ),
  },

  {
    id: "logs-diagnostics",
    category: "Core Observability",
    title: "Server Events & Deadlocks",
    keywords: "deadlock logs rollbacks temp files lock wait checkpoint replication conflict server events log_lock_waits",
    content: (
      <>
        <h2>Server Events & Deadlocks</h2>
        <p>
          Located at <code>/databases/[id]/logs</code>. Shows what PostgreSQL counted in a period: deadlocks, rollbacks, queries canceled on a replica, and temp files.
        </p>
        <p>
          PG Vitals reads these from PostgreSQL&apos;s counters every 5 minutes. It doesn&apos;t read the log files of the server. The numbers cover only the chosen period, not everything since the server started, and the first ones need two checks.
        </p>

        <h3>Events it notices</h3>
        <ul>
          <li><strong>Deadlocks</strong>: any since the last check.</li>
          <li><strong>Rollbacks</strong>: from 10% of all transactions. Critical only when the share is three times the usual one. Now also shows a high share as &quot;Worth a look&quot;. It sends no message.</li>
          <li><strong>Waits for locks</strong> and <strong>failed transactions left open</strong>: seen at the moment of a check.</li>
          <li><strong>Early checkpoints</strong>: the WAL reached <code>max_wal_size</code> before the next planned checkpoint.</li>
          <li><strong>Canceled on a replica</strong>: queries stopped so that the replica could keep up.</li>
        </ul>

        <h3>Finding the cause of a deadlock</h3>
        <ol>
          <li>Choose the period, and show only deadlocks.</li>
          <li>Open the event. <strong>Open this moment</strong> shows the sessions from that time, and <strong>Queries at this time</strong> shows what ran.</li>
          <li>
            For the exact statements, look in the log of your PostgreSQL server or in the console of your hosting provider. This setting also logs long waits for locks:
            <div data-block><CodeBlock code={`log_lock_waits = on`} copyLabel="Copy" /></div>
          </li>
        </ol>
      </>
    ),
  },

  {
    id: "pooler-monitoring",
    category: "Core Observability",
    title: "PgBouncer",
    keywords: "pooler pgbouncer connection pool transaction pooling session pooling queue client wait exhaustion setup",
    content: (
      <>
        <h2>PgBouncer</h2>
        <p>
          Located at <code>/databases/[id]/pooler</code>. Shows how many clients wait for a connection from PgBouncer, for how long, and every pool with its database and user. Other poolers, such as RDS Proxy, can&apos;t be read.
        </p>

        <h3>Setting it up</h3>
        <ol>
          <li>
            Add a user for PG Vitals to <code>pgbouncer.ini</code> and to its user list, and reload PgBouncer:
            <div data-block><CodeBlock code={`[pgbouncer]\nstats_users = pgvitals`} copyLabel="Copy" /></div>
          </li>
          <li>On the Pooler page, an owner or admin enters the address of the admin console. It ends in <code>/pgbouncer</code>.</li>
          <li>Press <strong>Test</strong>, then <strong>Save</strong>. The address is stored encrypted and not shown again.</li>
        </ol>
        <p>PgBouncer is read every 5 minutes, so short waits can be missed. To be told about waiting clients, turn on the alert <strong>Pool Exhaustion</strong>.</p>

        <h3>When clients wait</h3>
        <ol>
          <li>Look on Now for long transactions. In transaction mode, each one keeps a server connection until it ends.</li>
          <li>If the database has connections to spare, raise <code>default_pool_size</code>, or <code>pool_size</code> for this database.</li>
          <li>If the connections are busy with slow queries, look at Queries first. A larger pool would make them slower.</li>
        </ol>
        <p>
          <strong>Prepared statements:</strong> in transaction mode, PgBouncer before 1.21 can&apos;t handle them. Turn them off in your application, for example with <code>pgbouncer=true</code> in Prisma.
        </p>
      </>
    ),
  },

  {
    id: "schema-explorer",
    category: "Core Observability",
    title: "Schema Changes",
    keywords: "schema changes tables columns indexes created dropped changed migration history",
    content: (
      <>
        <h2>Schema Changes</h2>
        <p>
          Located at <code>/databases/[id]/schema</code>. Lists tables, columns and indexes that were created, dropped or changed, by day. For a changed column type or index, it shows what it was before.
        </p>
        <p>
          PG Vitals compares the schema every 5 minutes. The time shown is when the change was found, so it can be up to 5 minutes older. Changes appear once the schema was seen twice.
        </p>

        <h3>Did a change slow things down?</h3>
        <ol>
          <li>Search for the table or index, or choose one type of change, such as <strong>Index dropped</strong>.</li>
          <li>Compare the days before and after it on the Queries page.</li>
        </ol>
      </>
    ),
  },

  {
    id: "incidents",
    category: "Core Observability",
    title: "Incidents and causes",
    keywords: "incident root cause why outage timeline what changed evidence notes acknowledge report postmortem review",
    content: (
      <>
        <h2>Incidents and causes</h2>
        <p>
          Located at <code>/databases/[id]/incidents</code>. Problems that affect each other are one incident: a service that leaves transactions open, the sessions it blocks, and the connections that run out. Every message links to its incident, and so do problems on Now and alerts.
        </p>

        <h3>What an incident shows</h3>
        <ul>
          <li><strong>Likely cause</strong>: why it happened, how strong the evidence is, and SQL to copy for now and for later. If no cause fits, it says so.</li>
          <li><strong>What changed, in order</strong>: each number over time beside its value before. Drag across the chart, or use the arrow keys, to compare any moment.</li>
          <li><strong>Causes we checked</strong>: the evidence for and against each one, and what is unknown.</li>
          <li><strong>Activity and notes</strong>: what happened, who got a message, and what your team wrote.</li>
        </ul>

        <h3>During an outage</h3>
        <ol>
          <li>Click <strong>Take this incident</strong>, so your team knows that you are on it. Reminders stop, but you still get a message if it gets worse.</li>
          <li>Read the cause and its evidence, then copy the SQL and run it yourself. PG Vitals doesn&apos;t change your database. Ending a session undoes what it hasn&apos;t committed.</li>
          <li>Click <strong>Copy report</strong> for a ticket or a review. It is Markdown, with your notes.</li>
        </ol>
        <p>
          PG Vitals only reads PostgreSQL. It can&apos;t see new releases, your server&apos;s CPU and disk, or PostgreSQL&apos;s logs, and the page says when one of these could matter.
        </p>
      </>
    ),
  },

  {
    id: "hints-audit",
    category: "Core Observability",
    title: "Hints and Config",
    keywords: "hints root cause incident audit logs rules idle in transaction connection hog blocking chain spike export csv json config settings shared_buffers alter system",
    content: (
      <>
        <h2>Hints</h2>
        <p>
          Located at <code>/databases/[id]/hints</code>. Eight rules look at every check for known causes of trouble. This page keeps what they noticed; <code>/databases/[id]</code> shows what is wrong now.
        </p>

        <h3>The 8 rules</h3>
        <Table label="The 8 rules" minWidth={480}>
            <thead>
              <tr>
                <th scope="col">Rule</th>
                <th scope="col">From</th>
                <th scope="col">Usual cause</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td><code>idle_in_transaction_long</code></td>
                <td>Session idle &gt; 300s</td>
                <td>Application opened <code>BEGIN</code> but failed to <code>COMMIT/ROLLBACK</code>, holding locks and blocking vacuuming.</td>
              </tr>
              <tr>
                <td><code>connection_hog</code></td>
                <td>Single app &gt; 70% connections</td>
                <td>A connection pool that leaks or is too large.</td>
              </tr>
              <tr>
                <td><code>blocking_chain_long</code></td>
                <td>Query blocked &gt; 30s</td>
                <td>A transaction waits for a lock. The hint names the session that holds it.</td>
              </tr>
              <tr>
                <td><code>connection_exhaustion</code></td>
                <td>Server at ≥ 80% of its limit</td>
                <td>Approaching the <code>max_connections</code> ceiling, counted across every database on the server; new connections will soon be refused.</td>
              </tr>
              <tr>
                <td><code>connection_spike</code></td>
                <td>≥ 50% more than at the check before, and at least 10 and 2% of the limit</td>
                <td>Sudden traffic, or application servers that restarted and opened their pools at once.</td>
              </tr>
              <tr>
                <td><code>cpu_pressure</code></td>
                <td>Running queries ≥ CPU cores, over 6 checks</td>
                <td>More queries want CPU than there are cores. An estimate from sessions that aren't waiting; enter your CPU cores on the Alerts page to turn it on.</td>
              </tr>
              <tr>
                <td><code>micro_query_lock_storm</code></td>
                <td>≥ 3 sessions with the same write wait for a lock</td>
                <td>Many transactions update the same row at once.</td>
              </tr>
              <tr>
                <td><code>lock_queue_storm</code></td>
                <td>≥ 2 transactions queued</td>
                <td>Sessions queue behind one transaction or a change to a table.</td>
              </tr>
            </tbody>
          </Table>

        <h3>Finding what happened</h3>
        <ol>
          <li>Open <code>/databases/[id]/hints</code> and choose a period.</li>
          <li>Filter by severity, or search for a service, SQL or session.</li>
          <li>Each problem is one row with when it was first and last seen, however many checks noticed it.</li>
          <li>Open a row for the cause, the measurements, the SQL that helps, and a link to that moment.</li>
          <li><strong>Save as CSV</strong> or <strong>JSON</strong> saves what you see, for a report.</li>
        </ol>

        <h3>Settings that suit your server</h3>
        <p>
          <code>/databases/[id]/config</code> shows your PostgreSQL settings. Enter the memory and CPU cores to get advice: <code>ALTER SYSTEM</code> for your own server, or a list of values for RDS, Azure and DigitalOcean. Changes that can do harm are off until you tick them.
        </p>
      </>
    ),
  },

  {
    id: "alerts-chatops",
    category: "Integrations & Settings",
    title: "Alerts & Channels",
    keywords: "alerts slack pagerduty teams webhook email smtp notification rules threshold",
    content: (
      <>
        <h2>Alerts & Channels</h2>
        <p>
          Located at <code>/databases/[id]/alerts</code>. Shows what is wrong, what was, and who gets told about it.
        </p>

        <h3>Channels</h3>
        <ul>
          <li><strong>Slack</strong>: messages with what was seen, the likely cause and a link.</li>
          <li><strong>PagerDuty</strong>: one incident for problems that belong together, closed when they are gone.</li>
          <li><strong>Microsoft Teams</strong>: a card in a channel.</li>
          <li><strong>Email</strong>: through your own SMTP server.</li>
          <li><strong>Webhook</strong>: JSON to your own address, signed with HMAC-SHA256 so that you can check where it came from.</li>
        </ul>

        <h3>Looking into an alert</h3>
        <ol>
          <li>Open alerts are at the top, then those of the chosen period that are over, with how long they lasted: from the first check that saw the problem to the last one.</li>
          <li>Open one for its cause, what was measured and what to do. <strong>Open this moment</strong> shows the sessions from when it started, and <strong>Queries at this time</strong> what ran around it.</li>
        </ol>

        <h3>Setting them up</h3>
        <ol>
          <li>On paid plans and trials, a new database has its recommended alerts on. For an older one, click <strong>Turn on recommended alerts</strong>.</li>
          <li>Under <strong>Channels</strong>, set up one or more, send a test, and save. Every alert of this database goes to them. Until you do, alerts only show in the dashboard.</li>
          <li>Saved addresses, keys and passwords are never shown again. Leave a field empty to keep what is saved. Switch a channel off to keep its settings for later.</li>
          <li>Under <strong>Rules</strong>, switch alerts on or off and change when they fire, then click <strong>Save changes</strong>. CPU Pressure, Connection Spike and Stalled Replication Slot start off.</li>
          <li>Only owners and admins can change these.</li>
        </ol>
        <p>
          Problems that belong together are one incident and share one message: 47 stuck sessions that also block others and use up the connections send one, not 49. You get another when it changes from warning to critical, or when the cooldown is over (15 minutes by default). An incident ends once its problems are gone for 5 minutes, so one that comes and goes doesn&apos;t send a message each time.
        </p>
      </>
    ),
  },

  {
    id: "team-billing",
    category: "Integrations & Settings",
    title: "Team & Billing",
    keywords: "team roles rbac billing pricing stripe seat owner admin member invoice subscription upgrade",
    content: (
      <>
        <h2>Team &amp; Billing</h2>
        <p>
          Team is at <code>/settings/team</code>, Billing at <code>/settings/billing</code>.
        </p>

        <h3>Roles</h3>
        <Table label="Roles" minWidth={480}>
            <thead>
              <tr>
                <th scope="col">Role</th>
                <th scope="col">May</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td><strong>Owner</strong></td>
                <td>Everything, including billing, roles and deleting databases.</td>
              </tr>
              <tr>
                <td><strong>Admin</strong></td>
                <td>Add databases, change alerts and other settings, invite and remove people. Not change roles or billing.</td>
              </tr>
              <tr>
                <td><strong>Member</strong></td>
                <td>See everything, change nothing.</td>
              </tr>
            </tbody>
          </Table>

        <h3>Inviting someone</h3>
            <ol>
              <li>On Team, enter their email address and a role.</li>
              <li>PG Vitals sends no email. Copy the message it shows, and send it yourself.</li>
              <li>They sign in with that address and accept the invitation in the app.</li>
            </ol>

            <h3>Subscription Plan Tiers</h3>
        <ul>
          <li><strong>Free ($0)</strong>: 1 Monitored Database, 1 User Seat, 24-hour telemetry retention. Perfect for hobbyists and individual developers.</li>
          <li><strong>Pro ($39/mo or $31/mo annual)</strong>: Up to 5 Databases, 3 Seats, 30-day retention, Index Advisor, VACUUM Bloat Sentinel, Slack and Email alerts.</li>
          <li><strong>Team ($149/mo or $119/mo annual)</strong>: Up to 20 Databases, Unlimited Seats, 90-day retention, Multi-environment grouping, Log Insights, Slack ChatOps, Priority SLA.</li>
        </ul>

        <h3>Managing Subscriptions & Invoices</h3>
        <ol>
          <li>Navigate to <code>/settings/billing</code>.</li>
          <li>Click <strong>"Manage Subscription"</strong> to open the secure Stripe Customer Portal.</li>
          <li>Update payment methods, view historical PDF receipts/invoices, or upgrade your plan tier instantly.</li>
        </ol>
      </>
    ),
  },

  {
    id: "developer-api",
    category: "Integrations & Settings",
    title: "API",
    keywords: "developer api openapi swagger rest endpoints curl automation token",
    content: (
      <>
        <h2>API</h2>
        <p>
          The app gets all its data from an API, which you can call too. There are no API keys yet: it accepts the session token of a signed-in person, which is only valid for about a minute. That is enough to try things out, not for a script that runs on its own.
        </p>
        <p>
          The collector describes every address at <code>/documentation</code>.
        </p>

        <h3>The most useful addresses</h3>
        <Table label="Addresses of the API" minWidth={520}>
          <thead>
            <tr><th scope="col">Address</th><th scope="col">Answer</th></tr>
          </thead>
          <tbody>
            <tr><td><code>GET /api/databases/:id/overview</code></td><td>Connections, sessions and what is wrong, now or at a moment (<code>at</code>).</td></tr>
            <tr><td><code>GET /api/databases/:id/queries</code></td><td>Queries of a period (<code>from</code>, <code>to</code>), compared with another one.</td></tr>
            <tr><td><code>GET /api/databases/:id/alerts</code></td><td>Alerts, open or over.</td></tr>
            <tr><td><code>GET /api/databases/:id/index-recommendations</code></td><td>Missing, unused, invalid, redundant and bloated indexes, with the SQL to fix them.</td></tr>
            <tr><td><code>GET /api/databases/:id/health</code></td><td>Cache hit, checkpoints, WAL and transaction IDs.</td></tr>
          </tbody>
        </Table>

        <h3>An example</h3>
        <div data-block><CodeBlock code={`curl "https://your-collector.example.com/api/databases/$DATABASE_ID/overview" \\\n  -H "Authorization: Bearer $SESSION_TOKEN"`} copyLabel="Copy" /></div>
        <p>To send alerts to your own system, use a webhook. See Alerts &amp; Channels.</p>
      </>
    ),
  },
];
