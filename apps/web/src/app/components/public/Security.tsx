import prose from "./Prose.module.css";

/** Only what the code does. Check it there before you add a sentence. */
export default function Security() {
  return (
    <article className={prose.prose}>
      <h2>In your database</h2>
      <h3>Checks can only read</h3>
      <p>Every check runs in a read-only transaction, so PostgreSQL itself refuses changes. PG Vitals gives up on a check that takes longer than 15 seconds, and normally keeps at most two connections open.</p>
      <h3>Its rights are yours to choose</h3>
      <p>
        PG Vitals has its own user with the role <code>pg_monitor</code>, which sees statistics, sessions and settings. The right to read tables is optional. PostgreSQL asks for it before it shows the plan of a query. PG Vitals then uses <code>EXPLAIN</code>, which doesn&apos;t run the query, and doesn&apos;t read your rows.
      </p>
      <h3>You run the fixes</h3>
      <p>To end a session, create an index or change a setting, PG Vitals gives you the SQL. It doesn&apos;t run it.</p>

      <h2>In PG Vitals</h2>
      <h3>Addresses are encrypted</h3>
      <p>The address of a database, with its password, is encrypted with AES-256-GCM before it is saved. The app never shows it again. Add <code>sslmode=require</code> to the address to encrypt the connection itself.</p>
      <h3>Values in SQL are replaced</h3>
      <p>PostgreSQL&apos;s query statistics contain <code>$1</code> instead of values. In running queries, PG Vitals replaces numbers and quoted text before it saves them. It recognizes them by their form, so a value in an unusual place can be missed.</p>
      <h3>Organizations are separate</h3>
      <p>Each request is checked against your organization, so nobody sees the databases of another one. Members can look, admins can change settings, and only owners change roles and billing.</p>
      <h3>An AI only gets what you send it</h3>
      <p>If an AI is set up on the server, the page names it. When you press <strong>Get advice</strong>, it gets the SQL and the plan of that query, and how often and how fast it runs. Nothing else is sent.</p>
      <h3>Webhooks are signed</h3>
      <p>Give a webhook a secret, and each message carries an HMAC-SHA256 signature. Your system can check that it came from PG Vitals.</p>

      <h2>Questions, or a problem you found</h2>
      <p>Write to <a href="mailto:security@pgvitals.dev">security@pgvitals.dev</a>.</p>
    </article>
  );
}
