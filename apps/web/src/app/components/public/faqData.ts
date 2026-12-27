export const FAQ_TOPICS = [
  { key: "general", label: "General" },
  { key: "load", label: "Load" },
  { key: "security", label: "Security" },
  { key: "setup", label: "Setup" },
  { key: "alerts", label: "Alerts" },
  { key: "trouble", label: "Trouble" },
] as const;

export interface Question {
  topic: (typeof FAQ_TOPICS)[number]["key"];
  q: string;
  a: string;
}

export const QUESTIONS: Question[] = [
  {
    topic: "general",
    q: "What is PG Vitals?",
    a: "It watches your PostgreSQL databases, tells you when something goes wrong, and shows what caused it: the session that blocks the others, the query that got slower, the index that is missing, or the setting that doesn't fit.",
  },
  {
    topic: "general",
    q: "How does it differ from pgAdmin or Datadog?",
    a: "pgAdmin shows a database while you look at it. PG Vitals keeps watching, so you can also see what happened last night. Datadog and similar tools watch your whole system. PG Vitals only does PostgreSQL, and goes from the symptom to the session, plan or index behind it, with the SQL that helps.",
  },
  {
    topic: "load",
    q: "How much load does it put on my database?",
    a: "It normally keeps at most two connections open, reads statistics that PostgreSQL collects anyway, and gives up on a check that takes longer than 15 seconds. How much that costs depends on your server, for example on how many tables it has. Its own queries carry the comment /* pgvitals */, so you can measure them in pg_stat_statements.",
  },
  {
    topic: "load",
    q: "How often does it check?",
    a: "Connections, sessions and locks every 10 seconds. Queries, plans, indexes, the schema, replication, PgBouncer and server events every 5 minutes. Table sizes once an hour.",
  },
  {
    topic: "security",
    q: "Does it read the data in my tables?",
    a: "No check reads your rows. PG Vitals reads PostgreSQL's statistics and its lists of tables and indexes. To see query plans, you can give its user the right to read tables, because PostgreSQL only shows a plan to a user who has it. PG Vitals then asks for the plan with EXPLAIN, which doesn't run the query. Without that right, everything except plans works.",
  },
  {
    topic: "security",
    q: "What happens to values in my SQL?",
    a: "PostgreSQL's query statistics replace them with $1 before PG Vitals sees them. In running queries, PG Vitals replaces numbers and quoted text itself before saving them. It recognizes them by their form, so don't rely on it for secrets written in unusual places.",
  },
  {
    topic: "security",
    q: "How are passwords of databases stored?",
    a: "The address with its password is encrypted with AES-256-GCM before it is saved, and the app never shows it again.",
  },
  {
    topic: "security",
    q: "Can PG Vitals change my database?",
    a: "Its checks run in read-only transactions, so PostgreSQL itself refuses changes. For fixes, such as ending a session or creating an index, PG Vitals gives you the SQL, and you decide whether to run it.",
  },
  {
    topic: "security",
    q: "Is anything sent to an AI?",
    a: "Only when you press Get advice for a query, and only if an AI is set up on the server. The page names it, and sends the SQL, the plan, and how often and how fast the query runs. The built-in rules work without it.",
  },
  {
    topic: "setup",
    q: "Which versions of PostgreSQL work?",
    a: "PostgreSQL 13 and newer. Older versions keep their query statistics in another form, which PG Vitals can't read.",
  },
  {
    topic: "setup",
    q: "Which providers work?",
    a: "Any PostgreSQL server that PG Vitals can reach over the network, such as AWS RDS and Aurora, Azure, DigitalOcean, Google Cloud SQL, Supabase, Neon or your own server. You may have to let it through a firewall first.",
  },
  {
    topic: "setup",
    q: "Do I need pg_stat_statements?",
    a: "For the speed of queries, yes. Connections, sessions, locks, vacuum and replication work without it. Load it with shared_preload_libraries, restart the server, then run CREATE EXTENSION IF NOT EXISTS pg_stat_statements;",
  },
  {
    topic: "setup",
    q: "Do I have to install something on the server?",
    a: "No. PG Vitals connects like any other client. You only create a user for it.",
  },
  {
    topic: "alerts",
    q: "Where can alerts go?",
    a: "Slack, PagerDuty, Microsoft Teams, email through your SMTP server, and webhooks with a signature. You can send a test to each one before you save it.",
  },
  {
    topic: "alerts",
    q: "Which alerts are on when I add a database?",
    a: "On paid plans and trials: connection exhaustion, connection hog, idle in transaction, blocking chain, lock queue, monitoring failure, plan regression, replication lag and WAL retention. They show in the app until you add a channel on the Alerts page.",
  },
  {
    topic: "alerts",
    q: "Will it flood our channel?",
    a: "Problems that belong together share one message: 47 stuck sessions that also block others and use up the connections send one, not 49. You get another when it gets worse, or when the cooldown is over, 15 minutes by default.",
  },
  {
    topic: "trouble",
    q: "Why does a query have no plan?",
    a: "PostgreSQL refused to explain it, and the page shows its reason. Often the user of PG Vitals may not read the table, the query uses a temporary table, or its text was too long and got cut off.",
  },
  {
    topic: "trouble",
    q: "Why can't it connect?",
    a: "The connection test names the cause. Most often a firewall doesn't let PG Vitals through, the password is wrong, or the server only accepts encrypted connections. For the last one, add ?sslmode=require to the address.",
  },
];
