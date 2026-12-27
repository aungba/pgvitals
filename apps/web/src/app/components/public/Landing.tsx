"use client";

import Link from "next/link";
import { useAuth } from "@clerk/nextjs";
import { EXAMPLE_LIMIT, EXAMPLE_PERIOD, examplePoints, exampleRoot, exampleUsed, exampleWaiting } from "../../lib/exampleIncident";
import SetupScript from "../connect/SetupScript";
import BlockingTree from "../ui/BlockingTree";
import { LinkButton } from "../ui/Button";
import CodeBlock from "../ui/CodeBlock";
import Finding from "../ui/Finding";
import { Panel, Row } from "../ui/Panel";
import WideChart, { wideSeries } from "../ui/WideChart";
import { Questions } from "./Faq";
import { QUESTIONS } from "./faqData";
import styles from "./Landing.module.css";
import PublicPage from "./PublicPage";

const clerkEnabled = !!process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;

/** What PG Vitals watches, with the topic of the docs about it. */
const WATCHES: { name: string; text: string; topic: string }[] = [
  { name: "Connections and locks", text: "Who holds the connections, and which session makes the others wait.", topic: "live-sessions" },
  { name: "Queries", text: "What got slower than just before, yesterday or last week.", topic: "query-performance" },
  { name: "Query plans", text: "When PostgreSQL switches to a worse plan, and what changed in it.", topic: "plan-regression" },
  { name: "Indexes", text: "Which are missing, unused or double. Test a new one without creating it.", topic: "index-advisor" },
  { name: "Vacuum and storage", text: "Dead rows, wasted space, growth and the age of transaction IDs.", topic: "vacuum-health" },
  { name: "Replication", text: "How far replicas are behind, and slots that fill the disk.", topic: "replication-sentinel" },
  { name: "PgBouncer", text: "How many clients wait for a connection, and in which pool.", topic: "pooler-monitoring" },
  { name: "Schema changes", text: "Tables, columns and indexes that were created, changed or dropped.", topic: "schema-explorer" },
  { name: "Server events", text: "Deadlocks, rollbacks, temp files and early checkpoints.", topic: "logs-diagnostics" },
  { name: "Settings", text: "Values that suit your server, also for RDS, Azure and DigitalOcean.", topic: "hints-audit" },
];

const CHANNELS = [
  ["Slack", "What was seen, and the likely cause"],
  ["PagerDuty", "One incident for related problems, closed when it is over"],
  ["Microsoft Teams", "A card in a channel"],
  ["Email", "Through your own SMTP server"],
  ["Webhook", "Signed JSON to your own address"],
];

const ASKED = ["How much load does it put on my database?", "Does it read the data in my tables?", "Which versions of PostgreSQL work?", "Can PG Vitals change my database?"];

/** What visitors see first. */
export default function Landing() {
  const { isSignedIn } = useAuth();
  const visitor = clerkEnabled && !isSignedIn;
  const start = (
    <LinkButton variant="primary" className={styles.big} href={visitor ? "/sign-up" : "/"}>{visitor ? "Start free" : "Open the app"}</LinkButton>
  );

  return (
    <PublicPage>
      <section className={styles.hero}>
        <h1>See what slows PostgreSQL down, and why</h1>
        <div>
          <p>
            PG Vitals checks your databases every 10 seconds, tells your team when something goes wrong, and shows the session, query or setting behind it.
          </p>
          <div className={styles.actions}>
            {start}
            <LinkButton className={styles.big} href="/quickstart">How to set it up</LinkButton>
          </div>
        </div>
      </section>

      <section id="preview" className={styles.example} aria-label="Example">
        <p className={styles.caption}>An example with made-up data. These are the parts you see in the app.</p>
        <WideChart
          title="14:06: one open transaction, and orders stop"
          text={`${exampleWaiting} sessions wait for it, and every new one takes another connection.`}
          figure={{ value: `${exampleUsed}%`, label: `${exampleUsed} of ${EXAMPLE_LIMIT} connections` }}
          data={examplePoints}
          layers={[
            { key: "idle", label: "Idle", color: wideSeries[3] },
            { key: "active", label: "Active or waiting", color: wideSeries[0] },
            { key: "open", label: "Open transaction", color: wideSeries[1] },
          ]}
          limit={EXAMPLE_LIMIT}
          period={EXAMPLE_PERIOD}
        />
        <Row>
          <Panel title={`${exampleWaiting} sessions wait for another`} width={320}>
            <BlockingTree root={exampleRoot} />
          </Panel>
          <Finding
            title={`Session ${exampleRoot.pid} is blocking ${exampleWaiting} others`}
            steps={[
              { label: "What we saw", value: `${exampleWaiting} sessions waiting`, note: "The longest for 6m 3s" },
              { label: "Where", value: exampleRoot.service, note: `User reports, session ${exampleRoot.pid}` },
              { label: "Why", value: "Its transaction was left open", note: "UPDATE orders SET exported = $1" },
            ]}
          >
            <CodeBlock code={`SELECT pg_terminate_backend(${exampleRoot.pid});`} copyLabel="Copy the fix" />
            <p className={styles.muted}>Ends the session and undoes what it hasn&apos;t committed. You run it, not PG Vitals.</p>
          </Finding>
        </Row>
      </section>

      <section id="features" className={styles.section}>
        <h2>What it watches</h2>
        <ul className={styles.watches}>
          {WATCHES.map(({ name, text, topic }) => (
            <li key={topic}>
              <Link href={`/docs#${topic}`}>{name}</Link>
              <p>{text}</p>
            </li>
          ))}
        </ul>
      </section>

      <section className={`${styles.section} ${styles.halves}`}>
        <div>
          <h2>It tells you once, with the cause</h2>
          <p>
            47 stuck sessions send one message, not 47, also when they block others and use up the connections. You get another when it gets worse. Each one names the likely cause when the data shows it.
          </p>
          <p>A new database starts with the alerts that most servers need. You choose the limits.</p>
        </div>
        <dl className={styles.channels}>
          {CHANNELS.map(([name, text]) => (
            <div key={name}>
              <dt>{name}</dt>
              <dd>{text}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section id="how-it-works" className={`${styles.section} ${styles.halves}`}>
        <div>
          <h2>One user in your database, nothing to install</h2>
          <ol>
            <li>Run this SQL in the database to monitor.</li>
            <li>Enter its address and test the connection. You see what works, and the SQL for what doesn&apos;t.</li>
            <li>The first numbers appear within seconds.</li>
          </ol>
          <p>It works with PostgreSQL 13 and newer on RDS, Azure, DigitalOcean, other providers and your own servers.</p>
          <LinkButton href="/quickstart">Read the quickstart</LinkButton>
        </div>
        <SetupScript />
      </section>

      <section id="security" className={styles.section}>
        <h2>Careful with your database</h2>
        <ul className={styles.facts}>
          <li><strong>It only reads.</strong> Checks run in read-only transactions, so PostgreSQL itself refuses changes.</li>
          <li><strong>It doesn&apos;t read your rows.</strong> It reads statistics. You decide whether it may also see query plans.</li>
          <li><strong>It encrypts addresses.</strong> They are stored with AES-256-GCM, and never shown again.</li>
        </ul>
        <p><Link href="/security" className={styles.more}>More about security</Link></p>
      </section>

      <section id="faq" className={styles.section}>
        <h2>Questions</h2>
        <Questions questions={QUESTIONS.filter((x) => ASKED.includes(x.q))} />
        <p><Link href="/faq" className={styles.more}>All questions</Link></p>
      </section>

      <section className={styles.end}>
        <h2>Watch your first database</h2>
        {start}
      </section>
    </PublicPage>
  );
}
