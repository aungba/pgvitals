import Link from "next/link";
import SetupScript from "../connect/SetupScript";
import CodeBlock from "../ui/CodeBlock";
import { LinkButton } from "../ui/Button";
import prose from "./Prose.module.css";
import styles from "./Quickstart.module.css";

/** Where the firewall of each provider is. */
const PROVIDERS = [
  ["AWS RDS and Aurora", "A rule for the port in the security group"],
  ["Azure", "A firewall rule under Networking"],
  ["DigitalOcean", "A trusted source"],
  ["Google Cloud SQL", "An authorized network"],
  ["Supabase and Neon", "The address of the direct connection"],
];

export default function Quickstart() {
  return (
    <ol className={styles.steps}>
      <li>
        <h2>Create a user for PG Vitals</h2>
        <p>Run this as an administrator, in the database to monitor. It works with PostgreSQL 13 and newer.</p>
        <SetupScript />
        <p className={styles.small}>
          pg_stat_statements must also be in shared_preload_libraries, which needs a restart. Managed databases have a setting for it, and many have it on already.
        </p>
      </li>
      <li>
        <h2>Let PG Vitals reach the database</h2>
        <p>If the database is behind a firewall, allow PG Vitals on its port, usually 5432.</p>
        <dl className={styles.providers}>
          {PROVIDERS.map(([name, text]) => (
            <div key={name}>
              <dt>{name}</dt>
              <dd>{text}</dd>
            </div>
          ))}
        </dl>
      </li>
      <li>
        <h2>Add the database</h2>
        <div className={prose.prose}>
          <p>In the app, click <strong>Add database</strong>. Enter a name, the environment and the address:</p>
          <div data-block>
            <CodeBlock code="postgresql://pgvitals_monitor:your_password@db.example.com:5432/your_database?sslmode=require" copyLabel="Copy" />
          </div>
          <p><strong>Test the connection</strong> shows what works with this user, and the SQL for what doesn&apos;t. Then click <strong>Add database</strong>.</p>
        </div>
      </li>
      <li>
        <h2>Choose who gets told</h2>
        <p>
          On paid plans and trials, a new database has its recommended alerts on. Until you set up Slack, PagerDuty, Teams, email or a webhook on the Alerts page, they only show in the app.
        </p>
        <div className={styles.actions}>
          <LinkButton variant="primary" href="/databases/new">Add a database</LinkButton>
          <LinkButton href="/docs#live-sessions">What the app shows</LinkButton>
        </div>
        <p className={styles.small}>Something doesn&apos;t work? See <Link href="/faq">the questions</Link>.</p>
      </li>
    </ol>
  );
}
