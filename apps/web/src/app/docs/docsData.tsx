import React from "react";
import CodeCard from "../components/CodeCard";

export interface DocSection {
  id: string;
  category: "Getting Started" | "Core Observability" | "Integrations & Settings";
  title: string;
  badge?: string;
  keywords: string;
  content: React.ReactNode;
}

export const docCategories = [
  "Getting Started",
  "Core Observability",
  "Integrations & Settings",
] as const;

export const docSections: DocSection[] = [
  // =========================================================================
  // 1. Onboarding & Registration
  // =========================================================================
  {
    id: "onboarding",
    category: "Getting Started",
    title: "Onboarding & Registration",
    badge: "Start Here",
    keywords: "onboarding registration setup connect install role permission agentless read-only uri credentials rds aurora cloudsql supabase neon",
    content: (
      <div>
        <h2>🚀 Onboarding & Database Registration</h2>
        <p>
          PG Vitals is completely <strong>agentless</strong>. It monitors your PostgreSQL databases non-intrusively using standard read-only statistics catalog views. It does not install background daemons, binary agents, or proprietary extensions on your database host.
        </p>
        <p>
          Supported platforms include <strong>AWS RDS, AWS Aurora, Google Cloud SQL, Supabase, Neon, Azure Database for PostgreSQL, Tembo, Crunchy Data, and self-hosted instances</strong> (PostgreSQL 10 through 18+).
        </p>

        <div className="docs-callout docs-callout-info">
          <div className="docs-callout-icon">🛡️</div>
          <div>
            <strong>Zero Customer Data Access Guarantee:</strong> The <code>pg_read_all_stats</code> role only grants visibility into PostgreSQL engine catalogs (<code>pg_stat_activity</code>, <code>pg_stat_statements</code>, <code>pg_locks</code>, <code>pg_stat_user_tables</code>). PG Vitals never queries, copies, or stores customer application table data.
          </div>
        </div>

        <h3>Step 1: Create the Read-Only Monitoring Role</h3>
        <p>Connect to your PostgreSQL database with administrative privileges (e.g. via <code>psql</code> or your database GUI) and execute the setup script:</p>

        <CodeCard
          code={`-- 1. Create a dedicated monitoring user with connection ceiling
CREATE USER pgvitals_monitor WITH PASSWORD 'choose_a_strong_password' CONNECTION LIMIT 5;

-- 2. Grant statistics and catalog read permissions (PostgreSQL 14+)
GRANT CONNECT ON DATABASE your_database TO pgvitals_monitor;
GRANT pg_read_all_stats TO pgvitals_monitor;

-- 3. Enable statement-level query tracking (strongly recommended)
CREATE EXTENSION IF NOT EXISTS pg_stat_statements;

-- 4. (Optional) Enable zero-risk hypothetical index simulation
CREATE EXTENSION IF NOT EXISTS hypopg;`}
          language="sql"
          title="SQL · PostgreSQL 14, 15, 16, 17, 18+"
        />

        <details style={{ marginTop: 12, marginBottom: 24 }}>
          <summary style={{ cursor: "pointer", fontSize: "0.88rem", color: "var(--brand)", fontWeight: 600 }}>
            Need the setup script for PostgreSQL 10–13 Legacy?
          </summary>
          <div style={{ marginTop: 10 }}>
            <CodeCard
              code={`-- 1. Create a dedicated monitoring user with connection ceiling
CREATE USER pgvitals_monitor WITH PASSWORD 'choose_a_strong_password' CONNECTION LIMIT 5;

-- 2. Grant permissions for PostgreSQL 10, 11, 12, 13
GRANT CONNECT ON DATABASE your_database TO pgvitals_monitor;
GRANT pg_read_all_stats TO pgvitals_monitor;
GRANT USAGE ON SCHEMA public TO pgvitals_monitor;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO pgvitals_monitor;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO pgvitals_monitor;

-- 3. Enable statement-level query tracking
CREATE EXTENSION IF NOT EXISTS pg_stat_statements;`}
              language="sql"
              title="SQL · PostgreSQL 10, 11, 12, 13"
            />
          </div>
        </details>

        <h3>Step 2: Add Database in the Dashboard</h3>
        <ol>
          <li>Navigate to <strong>Databases → Add Database</strong> (or <code>/databases/new</code>) in your dashboard.</li>
          <li>Enter a recognizable <strong>Database Name</strong> (e.g. <code>Production US-East</code>).</li>
          <li>Select an <strong>Environment Tag</strong> (<code>production</code>, <code>staging</code>, or <code>development</code>).</li>
          <li>
            Paste your standard PostgreSQL connection URI:
            <div style={{ marginTop: 8, marginBottom: 8 }}>
              <CodeCard
                code="postgresql://pgvitals_monitor:your_password@db.example.com:5432/your_database?sslmode=require"
                language="uri"
                title="Connection URI Format"
              />
            </div>
          </li>
          <li>Click <strong>Test Connection</strong>. PG Vitals validates network reachability, TLS handshake, latency, engine version, and available extensions.</li>
          <li>Click <strong>Save & Start Monitoring</strong>. Live metrics begin streaming immediately.</li>
        </ol>

        <h3>Step 3: Network & Firewall Checklist</h3>
        <p>Ensure your cloud firewall or security group permits inbound TCP traffic from PG Vitals collector IPs on port <code>5432</code> (or your custom PostgreSQL port):</p>
        <ul>
          <li><strong>AWS RDS / Aurora</strong>: Add an inbound rule to your VPC Security Group allowing port 5432.</li>
          <li><strong>Google Cloud SQL</strong>: Add PG Vitals IP addresses to <em>Authorized Networks</em> or connect via Cloud SQL Auth Proxy.</li>
          <li><strong>Supabase / Neon</strong>: Ensure <em>Direct Connection</em> or <em>Connection Pooling</em> URI with <code>sslmode=require</code> is used.</li>
        </ul>
      </div>
    ),
  },

  // =========================================================================
  // 2. Live Sessions, Lock Trees & Time-Travel Replay
  // =========================================================================
  {
    id: "live-sessions",
    category: "Core Observability",
    title: "Live Sessions & Lock Trees",
    badge: "Real-Time",
    keywords: "live sessions lock trees blocking replay time travel radial connection gauge active idle in transaction terminate pid blocker",
    content: (
      <div>
        <h2>🔴 Live Sessions, Lock Trees & Time-Travel Replay</h2>
        <p>
          Located at <code>/databases/[id]</code>. This is your primary real-time command center. It streams live PostgreSQL connection activity, session states, and lock contention graphs pushed directly via Server-Sent Events (SSE) with zero browser polling overhead.
        </p>

        <h3>Key Interface Components & Metrics</h3>
        <div className="docs-table-wrap">
          <table className="docs-table">
            <thead>
              <tr>
                <th>Element</th>
                <th>Interpretation & Safe Thresholds</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td><strong>Radial Connection Gauge</strong></td>
                <td>
                  Visualizes connections to the whole server vs. <code>max_connections</code>. Displays <strong>Green</strong> (&lt; 80%), <strong>Amber Warning</strong> (≥ 80%), and <strong>Critical Red</strong> (≥ 90%).
                </td>
              </tr>
              <tr>
                <td><strong>Composition Bar</strong></td>
                <td>
                  Horizontal breakdown of <strong>Active</strong> (green: executing queries), <strong>Idle in Transaction</strong> (amber: holding locks without active query), and <strong>Idle</strong> (purple: waiting for client).
                </td>
              </tr>
              <tr>
                <td><strong>Headroom Counter</strong></td>
                <td>
                  Calculates exact remaining connection slots available before reaching connection saturation or rejection.
                </td>
              </tr>
              <tr>
                <td><strong>Lock Contention Trees</strong></td>
                <td>
                  Hierarchical tree identifying the <strong>Root Blocker session ID (PID)</strong> at the apex and all cascading blocked queries queued beneath it.
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <h3>Step-by-Step Usage: Diagnosing & Terminating a Lock Storm</h3>
        <ol>
          <li>
            <strong>Inspect Connection Gauge:</strong> If active connections or <em>Idle in Transaction</em> counts spike suddenly, look at the <strong>Active Sessions Table</strong> directly below.
          </li>
          <li>
            <strong>Filter by State:</strong> Click the <strong>"Waiting on Locks"</strong> or <strong>"Idle in Transaction"</strong> filter chip to isolate problematic sessions.
          </li>
          <li>
            <strong>Identify the Root Blocker:</strong> When sessions are blocked, PG Vitals highlights the root blocker session in red at the top of the lock tree, showing the SQL query, elapsed duration, client application, and blocked session count.
          </li>
          <li>
            <strong>Terminate the Culprit:</strong> Click the <strong>⚡ Terminate Blocker</strong> button. A confirmation modal will appear displaying the PID and statement. Confirm termination to execute:
            <div style={{ marginTop: 8, marginBottom: 8 }}>
              <CodeCard
                code="SELECT pg_terminate_backend(blocking_pid);"
                language="sql"
                title="SQL · Blocker Session Termination"
              />
            </div>
            The blocked queue clears instantly, and live streaming metrics reflect the restored throughput.
          </li>
        </ol>

        <h3>Time-Travel Session Replay Mode</h3>
        <p>
          Investigating incidents that occurred while you were away? PG Vitals records high-frequency session snapshots continuously:
        </p>
        <ol>
          <li>Click any point or spike on the <strong>Connection History Time-Series Chart</strong>.</li>
          <li>The dashboard enters <strong>Replay Mode</strong> (indicated by a distinctive amber banner).</li>
          <li>Use <strong>◀ Step Backward</strong> and <strong>▶ Step Forward</strong> to scrub through historical incident snapshots second-by-second.</li>
          <li>Inspect which query was blocking tables, which user initiated it, and how locks cascaded at that exact moment.</li>
          <li>Click <strong>"Exit Replay"</strong> to return to live streaming.</li>
        </ol>
      </div>
    ),
  },

  // =========================================================================
  // 3. Query Performance, P95/P99 & I/O Diagnostics
  // =========================================================================
  {
    id: "query-performance",
    category: "Core Observability",
    title: "Query Performance & P95/P99",
    badge: "Analytics",
    keywords: "queries query performance p95 p99 latency tail latency pg_stat_statements io disk temp blks work_mem slow queries explain covering index",
    content: (
      <div>
        <h2>⚡ Query Performance & Tail Latency Engine</h2>
        <p>
          Located at <code>/databases/[id]/queries</code>. Combines continuous <code>pg_stat_statements</code> delta collection with statistical modeling to reveal slow queries, tail latency spikes, disk I/O bottlenecks, and statement-specific optimization opportunities.
        </p>

        <h3>Key Metrics & What They Mean</h3>
        <ul>
          <li><strong>Calls / sec</strong>: Statement throughput frequency.</li>
          <li><strong>Mean Latency</strong>: Average execution duration across calls.</li>
          <li><strong>P95 / P99 Tail Latencies</strong>: Directional 95th and 99th percentile estimates. Highlights queries that appear fast on average (e.g. 10ms mean) but experience brutal tail spikes (e.g. 1,500ms P99) during traffic bursts.</li>
          <li><strong>Disk I/O Wait %</strong>: Percentage of total execution time spent waiting on disk reads/writes (available when <code>track_io_timing = on</code>).</li>
          <li><strong>Temp Blocks Written</strong>: Queries spilling work to temporary disk files because query memory exceeds <code>work_mem</code>.</li>
        </ul>

        <h3>Step-by-Step Query Optimization Workflow</h3>
        <ol>
          <li>
            <strong>Choose a Period:</strong> Pick 1h to 30d, or <strong>Custom</strong> for exact times. Each number then covers only that period. PG Vitals checks every 5 minutes, and PostgreSQL counts a query when it finishes.
          </li>
          <li>
            <strong>See What Changed:</strong> Click <strong>Biggest Change</strong> to list the queries that added the most database time since the period before. <strong>Slower</strong> means the average time rose by 30% or more. In Alert History, <strong>Queries at this time</strong> opens the period around an alert.
          </li>
          <li>
            <strong>Sort by Impact:</strong> Click the <strong>Total Time %</strong> column header to sort queries by their share of database CPU and I/O resources.
          </li>
          <li>
            <strong>Check the Heuristic Advice Badge:</strong> PG Vitals automatically classifies query patterns and displays targeted optimization advice:
          </li>
        </ol>

        <div className="docs-table-wrap">
          <table className="docs-table">
            <thead>
              <tr>
                <th>Statement Pattern</th>
                <th>Diagnostic Condition</th>
                <th>Actionable User Workflow</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td><strong>High-Volume INSERT</strong></td>
                <td>&gt; 500 calls, &lt; 15ms avg</td>
                <td>Batch individual inserts into multi-row <code>VALUES (...), (...)</code> chunks or use PostgreSQL <code>COPY</code> to reduce WAL and network roundtrips.</td>
              </tr>
              <tr>
                <td><strong>High-Volume UPDATE</strong></td>
                <td>&gt; 500 calls, &lt; 15ms avg</td>
                <td>Batch updates with <code>UPDATE ... FROM (VALUES (...))</code> or <code>WHERE id = ANY(...)</code> instead of single-row loop updates.</td>
              </tr>
              <tr>
                <td><strong>Unindexed SELECT Lookup</strong></td>
                <td>Sequential scan on point query</td>
                <td>Click <strong>"Generate Covering Index"</strong> to produce a non-blocking index with <code>INCLUDE</code> columns.</td>
              </tr>
              <tr>
                <td><strong>Disk Temp Spill</strong></td>
                <td><code>temp_blks_written &gt; 0</code></td>
                <td>Query sort/hash exceeds memory. Increase <code>work_mem</code> for that session or optimize <code>ORDER BY / GROUP BY</code> clauses.</td>
              </tr>
            </tbody>
          </table>
        </div>

        <h3>Generating Covering Indexes with <code>INCLUDE</code></h3>
        <p>
          For point-lookup queries, PG Vitals extracts the query's filter columns and projection list, generating production-ready non-blocking DDL:
        </p>

        <CodeCard
          code={`-- Non-blocking covering index generated by PG Vitals
CREATE INDEX CONCURRENTLY idx_orders_customer_status
ON "orders" (customer_id)
INCLUDE (status, total_amount, created_at);`}
          language="sql"
          title="SQL · Non-Blocking Covering Index"
        />

        <div className="docs-callout docs-callout-info">
          <div className="docs-callout-icon">💡</div>
          <div>
            <strong>Pro-Tip (Enable I/O Timing):</strong> Enable <code>track_io_timing = on</code> in your <code>postgresql.conf</code> or cloud parameter group. This unlocks granular disk vs. CPU bottleneck classification across all queries.
          </div>
        </div>
      </div>
    ),
  },

  // =========================================================================
  // 4. Index Advisor & HypoPG Simulation
  // =========================================================================
  {
    id: "index-advisor",
    category: "Core Observability",
    title: "Index advice",
    badge: "Advisor",
    keywords: "index advisor hypopg simulation missing indexes unused indexes invalid redundant bloat reindex concurrently zero downtime",
    content: (
      <div>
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
          <li><strong>Bloated</strong>: over 30% and over 10 MB of the index is probably empty.</li>
        </ul>

        <h3>Following the advice</h3>
        <ol>
          <li>Open a row to see the reason and the SQL. Search and filters are kept in the address, so you can share the view.</li>
          <li>For a missing index, click <strong>Run the test</strong>. The <code>hypopg</code> extension compares the estimated cost of the query with and without the index, and creates nothing.</li>
          <li>Run the SQL yourself, then click <strong>Check now</strong>. Advice that you followed is gone.</li>
          <li>Dismiss what doesn&apos;t fit. It stays dismissed until you bring it back.</li>
        </ol>

        <CodeCard
          code={`-- Create an index while writes go on
CREATE INDEX CONCURRENTLY idx_users_org_id ON "public"."users" (org_id);

-- Remove one that nothing needs
DROP INDEX CONCURRENTLY "public"."idx_legacy_unused";

-- Rebuild a bloated one
REINDEX INDEX CONCURRENTLY "public"."idx_orders_created_at";`}
          language="sql"
          title="SQL · Index changes"
        />

        <div className="docs-callout docs-callout-warning">
          <div className="docs-callout-icon">⚠️</div>
          <div>
            <strong>Important:</strong> without <code>CONCURRENTLY</code>, <code>CREATE INDEX</code> stops all writes to the table until it is done.
          </div>
        </div>
      </div>
    ),
  },

  // =========================================================================
  // 5. EXPLAIN Plan Visualizer & Regression Diff
  // =========================================================================
  {
    id: "plan-regression",
    category: "Core Observability",
    title: "Query plans",
    badge: "Deep Dive",
    keywords: "explain plan visualizer regression diff execution plan cost surge scan nested loop analyze tree capture paste ai advice",
    content: (
      <div>
        <h2>Query plans</h2>
        <p>
          Located at <code>/databases/[id]/plans</code>. PG Vitals saves the plans of your busiest queries every 5 minutes, and tells you when PostgreSQL switches to a worse one.
        </p>

        <h3>When a plan gets worse</h3>
        <ul>
          <li><strong>Cost</strong>: the estimated cost rises by 30% (warning) or 100% (critical).</li>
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

        <CodeCard
          code={`ANALYZE "public"."orders";

-- Optional: more detail for a column with very uneven values
ALTER TABLE "public"."orders" ALTER COLUMN customer_id SET STATISTICS 500;
ANALYZE "public"."orders";`}
          language="sql"
          title="SQL · Refresh statistics"
        />
      </div>
    ),
  },

  // =========================================================================
  // 6. VACUUM Health, Bloat & Storage Sentinel
  // =========================================================================
  {
    id: "vacuum-health",
    category: "Core Observability",
    title: "Vacuum & Storage",
    badge: "Health",
    keywords: "vacuum health bloat storage dead tuples rows xid wraparound transaction id hot heap only tuple checkpoint wal archiving growth",
    content: (
      <div>
        <h2>Vacuum & Storage</h2>
        <p>
          Located at <code>/databases/[id]/health</code>. The page starts with <strong>What needs attention</strong>, the most serious first, with a link to the details. If a part couldn&apos;t be checked, the list says which.
        </p>

        <h3>When PG Vitals warns</h3>
        <div className="docs-table-wrap">
          <table className="docs-table">
            <thead>
              <tr>
                <th>What</th>
                <th>From</th>
                <th>Why it matters</th>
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
          </table>
        </div>

        <h3>Cleaning up a table</h3>
        <ol>
          <li>Open the table from the list, or in <strong>Dead rows by table</strong>.</li>
          <li>
            Copy the SQL. Reads and writes go on while it runs:
            <div style={{ marginTop: 8, marginBottom: 8 }}>
              <CodeCard code={`VACUUM (ANALYZE) "public"."orders";`} language="sql" title="SQL · Vacuum one table" />
            </div>
          </li>
          <li>
            To make autovacuum start earlier for this table, at 2% dead rows instead of 20%:
            <div style={{ marginTop: 8, marginBottom: 8 }}>
              <CodeCard code={`ALTER TABLE "public"."orders" SET (autovacuum_vacuum_scale_factor = 0.02);`} language="sql" title="SQL · Earlier autovacuum" />
            </div>
          </li>
        </ol>
        <div className="docs-callout docs-callout-warning">
          <div className="docs-callout-icon">⚠️</div>
          <div>
            <strong>VACUUM FULL blocks the table:</strong> it gives empty space back to the disk, but nobody can read or write the table until it is done. The extension <code>pg_repack</code> does it without blocking.
          </div>
        </div>

        <h3>Storage</h3>
        <p>
          The <strong>Storage</strong> tab shows the size of each table and its indexes, how much it grew per day over the last 7 days, and how much of it is read from memory. PG Vitals can&apos;t see how large the disk is, so it doesn&apos;t say when it will be full.
        </p>
      </div>
    ),
  },

  // =========================================================================
  // 7. Autovacuum Starvation & Worker Contention
  // =========================================================================
  {
    id: "autovacuum-sentinel",
    category: "Core Observability",
    title: "Autovacuum",
    badge: "Health",
    keywords: "autovacuum starvation worker contention max workers vacuum cost limit waiting tables",
    content: (
      <div>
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
            <div style={{ marginTop: 8, marginBottom: 8 }}>
              <CodeCard code={`ALTER TABLE "public"."audit_logs" SET (autovacuum_vacuum_cost_limit = 2000, autovacuum_vacuum_scale_factor = 0.05);`} language="sql" title="SQL · Settings of one table" />
            </div>
          </li>
          <li>
            If many tables wait, allow more work at once. <code>autovacuum_max_workers</code> needs a restart before PostgreSQL 18:
            <div style={{ marginTop: 8, marginBottom: 8 }}>
              <CodeCard code={`autovacuum_max_workers = 6\nautovacuum_vacuum_cost_limit = 1000`} language="ini" title="Config · postgresql.conf" />
            </div>
          </li>
        </ol>
      </div>
    ),
  },

  // =========================================================================
  // 8. Streaming Replication Lag & Slot Sentinel
  // =========================================================================
  {
    id: "replication-sentinel",
    category: "Core Observability",
    title: "Replication & Slots",
    badge: "High Availability",
    keywords: "replication lag streaming replica replication slot wal retention byte lag lost slot drop slot cdc debezium",
    content: (
      <div>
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
            <div style={{ marginTop: 8, marginBottom: 8 }}>
              <CodeCard code={`SELECT pg_drop_replication_slot('debezium_orders_slot');`} language="sql" title="SQL · Drop a replication slot" />
            </div>
          </li>
        </ol>
      </div>
    ),
  },

  // =========================================================================
  // 9. Deadlock & Slow Query Log Diagnostics
  // =========================================================================
  {
    id: "logs-diagnostics",
    category: "Core Observability",
    title: "Server Events & Deadlocks",
    badge: "Diagnostics",
    keywords: "deadlock logs rollbacks temp files lock wait checkpoint replication conflict server events log_lock_waits",
    content: (
      <div>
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
          <li><strong>Rollbacks</strong>: unusually many since the last check.</li>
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
            <div style={{ marginTop: 8, marginBottom: 8 }}>
              <CodeCard code={`log_lock_waits = on`} language="ini" title="Config · postgresql.conf" />
            </div>
          </li>
        </ol>
      </div>
    ),
  },

  // =========================================================================
  // 10. Connection Pooler & PgBouncer Monitoring
  // =========================================================================
  {
    id: "pooler-monitoring",
    category: "Core Observability",
    title: "PgBouncer",
    badge: "Infrastructure",
    keywords: "pooler pgbouncer connection pool transaction pooling session pooling queue client wait exhaustion setup",
    content: (
      <div>
        <h2>PgBouncer</h2>
        <p>
          Located at <code>/databases/[id]/pooler</code>. Shows how many clients wait for a connection from PgBouncer, for how long, and every pool with its database and user. Other poolers, such as RDS Proxy, can&apos;t be read.
        </p>

        <h3>Setting it up</h3>
        <ol>
          <li>
            Add a user for PG Vitals to <code>pgbouncer.ini</code> and to its user list, and reload PgBouncer:
            <div style={{ marginTop: 8, marginBottom: 8 }}>
              <CodeCard code={`[pgbouncer]\nstats_users = pgvitals`} language="ini" title="Config · pgbouncer.ini" />
            </div>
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
      </div>
    ),
  },

  // =========================================================================
  // 11. Schema Explorer & Table Inspector
  // =========================================================================
  {
    id: "schema-explorer",
    category: "Core Observability",
    title: "Schema Changes",
    badge: "History",
    keywords: "schema changes tables columns indexes created dropped changed migration history",
    content: (
      <div>
        <h2>Schema Changes</h2>
        <p>
          Located at <code>/databases/[id]/schema</code>. Lists tables, columns and indexes that were created, dropped or changed, by day. For a changed column type or index, it shows what it was before.
        </p>
        <p>
          PG Vitals compares the schema once a day. The time shown is when the change was found, so it can be up to a day older. Changes appear once the schema was seen twice.
        </p>

        <h3>Did a change slow things down?</h3>
        <ol>
          <li>Search for the table or index, or choose one type of change, such as <strong>Index dropped</strong>.</li>
          <li>Compare the days before and after it on the Queries page.</li>
        </ol>
      </div>
    ),
  },

  // =========================================================================
  // 12. Root Cause Hints & Incident Audit Logs
  // =========================================================================
  {
    id: "hints-audit",
    category: "Core Observability",
    title: "Hints and Config",
    badge: "Rules",
    keywords: "hints root cause incident audit logs rules idle in transaction connection hog blocking chain spike export csv json config settings shared_buffers alter system",
    content: (
      <div>
        <h2>Hints</h2>
        <p>
          Located at <code>/databases/[id]/hints</code>. Eight rules look at every check for known causes of trouble. This page keeps what they noticed; <code>/databases/[id]</code> shows what is wrong now.
        </p>

        <h3>The 8 rules</h3>
        <div className="docs-table-wrap">
          <table className="docs-table">
            <thead>
              <tr>
                <th>Rule Name</th>
                <th>Trigger Threshold</th>
                <th>Root Cause & Diagnostic Impact</th>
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
                <td>Leaky connection pool or rogue worker process monopolizing available slots.</td>
              </tr>
              <tr>
                <td><code>blocking_chain_long</code></td>
                <td>Query blocked &gt; 30s</td>
                <td>Transaction waiting on row or table lock with root blocker PID identified.</td>
              </tr>
              <tr>
                <td><code>connection_exhaustion</code></td>
                <td>Server at ≥ 80% of its limit</td>
                <td>Approaching the <code>max_connections</code> ceiling, counted across every database on the server; new connections will soon be refused.</td>
              </tr>
              <tr>
                <td><code>connection_spike</code></td>
                <td>&gt; 50% surge between cycles</td>
                <td>Sudden traffic spike or application server restart opening massive connection pools simultaneously.</td>
              </tr>
              <tr>
                <td><code>cpu_pressure</code></td>
                <td>Running queries ≥ CPU cores, over 6 checks</td>
                <td>More queries want CPU than there are cores. An estimate from sessions that aren't waiting; enter your CPU cores on the Alerts page to turn it on.</td>
              </tr>
              <tr>
                <td><code>micro_query_lock_storm</code></td>
                <td>High concurrency on hot rows</td>
                <td>Multiple concurrent transactions updating the exact same primary key row simultaneously.</td>
              </tr>
              <tr>
                <td><code>lock_queue_storm</code></td>
                <td>≥ 2 transactions queued</td>
                <td>Cascading lock backlog queued behind a single blocking transaction or DDL statement.</td>
              </tr>
            </tbody>
          </table>
        </div>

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
      </div>
    ),
  },

  // =========================================================================
  // 13. Multi-Channel Alerts & Slack ChatOps
  // =========================================================================
  {
    id: "alerts-chatops",
    category: "Integrations & Settings",
    title: "Alerts & Channels",
    badge: "Integrations",
    keywords: "alerts slack pagerduty teams webhook email smtp notification rules threshold",
    content: (
      <div>
        <h2>Alerts & Channels</h2>
        <p>
          Located at <code>/databases/[id]/alerts</code>. Routes real-time alerts to your team's existing communication and on-call tools whenever performance thresholds are breached or anomalies are detected.
        </p>

        <h3>Supported Notification Channels</h3>
        <ul>
          <li><strong>Slack</strong>: Messages with the cause and a link to the alert.</li>
          <li><strong>PagerDuty</strong>: One incident per alert type, closed when the problem is gone.</li>
          <li><strong>Microsoft Teams</strong>: Adaptive Cards delivered to your engineering channels.</li>
          <li><strong>Email (SMTP)</strong>: HTML incident summaries with diagnostic root cause context.</li>
          <li><strong>Custom Webhooks</strong>: Raw JSON POST payloads with HMAC-SHA256 signature headers for automated infrastructure webhooks.</li>
        </ul>

        <h3>Looking into an alert</h3>
        <ol>
          <li>Open alerts are at the top, then those of the chosen period that are over, with how long they lasted.</li>
          <li>Open one for its cause, what was measured and what to do. <strong>Open this moment</strong> shows the sessions from when it started, and <strong>Queries at this time</strong> what ran around it.</li>
        </ol>

        <h3>Step-by-Step Channel Configuration</h3>
        <ol>
          <li>Navigate to <code>/databases/[id]/alerts</code>. On paid plans and trials, a new database has its recommended alerts on. For an older one, click <strong>Turn on recommended alerts</strong>.</li>
          <li>Under <strong>Channels</strong>, set up one or more, send a test, and save. Every alert of this database goes to them. Until you do, alerts only show in the dashboard.</li>
          <li>Saved addresses, keys and passwords are never shown again. Leave a field empty to keep what is saved. Switch a channel off to keep its settings for later.</li>
          <li>Under <strong>Rules</strong>, switch alerts on or off and change when they fire, then click <strong>Save changes</strong>. CPU Pressure, Connection Spike and Stalled Replication Slot start off.</li>
          <li>Only owners and admins can change these.</li>
        </ol>
        <p>
          Alerts of the same type share one message, so 47 stuck sessions send one, not 47. You get another when it gets worse, or when the cooldown is over (15 minutes by default). PagerDuty gets one incident per alert type.
        </p>
      </div>
    ),
  },

  // =========================================================================
  // 14. Teams, Roles & Billing
  // =========================================================================
  {
    id: "team-billing",
    category: "Integrations & Settings",
    title: "Teams, Roles & Billing",
    badge: "Organization",
    keywords: "team roles rbac billing pricing stripe seat owner admin member invoice subscription upgrade",
    content: (
      <div>
        <h2>🏢 Team Management, Roles & Billing</h2>
        <p>
          Located under <strong>Settings → Team</strong> (<code>/settings/team</code>) and <strong>Settings → Billing</strong> (<code>/settings/billing</code>). Manage your organization members, access permissions, and subscription plans.
        </p>

        <h3>Granular Role-Based Access Control (RBAC)</h3>
        <div className="docs-table-wrap">
          <table className="docs-table">
            <thead>
              <tr>
                <th>Role</th>
                <th>Permissions &amp; Capabilities</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td><strong>Owner</strong></td>
                <td>Full administrative access: invite/remove team members, manage billing and Stripe subscriptions, register/delete databases, and execute session terminations.</td>
              </tr>
              <tr>
                <td><strong>Admin</strong></td>
                <td>Can register/configure databases, manage alert channels and thresholds, run HypoPG simulations, and execute session terminations. Cannot modify billing.</td>
              </tr>
              <tr>
                <td><strong>Member</strong></td>
                <td>Read-only access to vitals dashboards, live sessions, query analytics, index suggestions, and logs. Cannot terminate sessions or modify database configurations.</td>
              </tr>
            </tbody>
          </table>
        </div>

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
      </div>
    ),
  },

  // =========================================================================
  // 15. Developer API & OpenAPI Explorer
  // =========================================================================
  {
    id: "developer-api",
    category: "Integrations & Settings",
    title: "Developer API & OpenAPI",
    badge: "API",
    keywords: "developer api openapi swagger rest endpoints sse curl fastify sdk automation",
    content: (
      <div>
        <h2>🔌 Developer API & Interactive OpenAPI Explorer</h2>
        <p>
          PG Vitals provides a comprehensive REST and Server-Sent Events (SSE) API built with Fastify and OpenAPI 3.1. You can programmatically query vitals, export historical snapshots, integrate with internal dashboards, or automate session terminations.
        </p>

        <h3>Interactive Swagger UI & OpenAPI 3.1 Spec</h3>
        <ul>
          <li><strong>Swagger Documentation Portal</strong>: Visit <code>http://localhost:3001/documentation</code> (or your collector URL) to test endpoints interactively in your browser.</li>
          <li><strong>OpenAPI Specification</strong>: Available at <code>/openapi.json</code> for generating client SDKs in TypeScript, Python, Go, or Java.</li>
        </ul>

        <h3>Core API Endpoints</h3>
        <div className="docs-table-wrap">
          <table className="docs-table">
            <thead>
              <tr>
                <th>Method</th>
                <th>Endpoint</th>
                <th>Description</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td><code>GET</code></td>
                <td><code>/api/databases/:id/overview</code></td>
                <td>Returns current connection gauge utilization, active sessions, and database health metrics.</td>
              </tr>
              <tr>
                <td><code>GET</code></td>
                <td><code>/api/databases/:id/live-sessions</code></td>
                <td>Server-Sent Events (SSE) push stream of real-time active sessions and lock contention trees.</td>
              </tr>
              <tr>
                <td><code>GET</code></td>
                <td><code>/api/databases/:id/rollups</code></td>
                <td>Retrieves pre-aggregated metric rollups (<code>5m</code>, <code>1h</code>, <code>1d</code>) over a specified time window.</td>
              </tr>
              <tr>
                <td><code>GET</code></td>
                <td><code>/api/databases/:id/queries</code></td>
                <td>Fetches <code>pg_stat_statements</code> delta metrics, calls/sec, and P95/P99 latency estimates.</td>
              </tr>
              <tr>
                <td><code>GET</code></td>
                <td><code>/api/databases/:id/index-recommendations</code></td>
                <td>Missing, unused, invalid, redundant and bloated indexes, with the SQL to fix them.</td>
              </tr>
              <tr>
                <td><code>GET</code></td>
                <td><code>/api/databases/:id/health</code></td>
                <td>Cache hit, checkpoints, WAL and transaction IDs, with what was counted in the last 24 hours.</td>
              </tr>
              <tr>
                <td><code>POST</code></td>
                <td><code>/api/databases/:id/sessions/:pid/terminate</code></td>
                <td>Executes safe session termination. Requires <code>admin</code> or <code>owner</code> API key.</td>
              </tr>
            </tbody>
          </table>
        </div>

        <h3>Sample API Request: Fetching Live Overview</h3>
        <CodeCard
          code={`curl -X GET "https://api.pgvitals.com/api/databases/db_12345/overview" \\
  -H "Authorization: Bearer YOUR_API_KEY" \\
  -H "Accept: application/json"`}
          language="bash"
          title="Bash · cURL"
        />
      </div>
    ),
  },
];
