import type { Facts } from "../facts.js";
import type { Advice, Cause } from "../types.js";

/* ===================================================================
   Causes of a database that can't be reached. The error says it.
   =================================================================== */

const CAUSES: { id: string; test: RegExp; title: string; why: string; now: Advice }[] = [
  {
    id: "full", test: /too many (clients|connections)|remaining connection slots/i, title: "The server has no free connections",
    why: "It refuses new connections, probably also those of your services.",
    now: { title: "Free some connections", text: "Restart the service that holds the most, or end idle connections. PostgreSQL keeps a few connections for administrators, so an administrator can still sign in." },
  },
  {
    id: "password", test: /password authentication failed|no password supplied|SASL|role ".*" does not exist/i, title: "The server doesn't accept the user or password",
    why: "The server runs and answers, but refuses the user of PG Vitals. Its password was probably changed.",
    now: { title: "Enter the new address", text: "Change the address of this database in PG Vitals, or set the old password again. Your services aren't affected by this." },
  },
  {
    id: "access", test: /no pg_hba\.conf entry/i, title: "The server doesn't allow connections from PG Vitals",
    why: "Its access rules have no entry for this user and address.",
    now: { title: "Allow the address", text: "Add it in pg_hba.conf, or in the network settings of your provider." },
  },
  {
    id: "database", test: /database ".*" does not exist/i, title: "The database doesn't exist any more",
    why: "The server answers, but has no database with this name. It was renamed or dropped.",
    now: { title: "Check the name", text: "If it was renamed, change its address in PG Vitals." },
  },
  {
    id: "starting", test: /starting up|shutting down|recovery mode|terminating connection due to administrator/i, title: "The server restarts",
    why: "It said so itself. After a crash it has to repeat its last changes, which can take minutes.",
    now: { title: "Wait, then look at its log", text: "The log says why it restarted. If it ran out of memory, lower work_mem or the number of connections." },
  },
  {
    id: "dns", test: /ENOTFOUND|EAI_AGAIN/, title: "The name of the server isn't known",
    why: "Its host name leads to no address. The server was removed or renamed, or DNS has a problem.",
    now: { title: "Check the host name", text: "Compare it with the one that your provider shows." },
  },
  {
    id: "refused", test: /ECONNREFUSED/, title: "PostgreSQL doesn't run, or listens on another port",
    why: "The machine answers, but nothing accepts connections on this port.",
    now: { title: "Check that PostgreSQL runs", text: "Look at the state of the server at your provider, or run systemctl status postgresql on it." },
  },
  {
    id: "network", test: /timeout|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|ECONNRESET|CONNECTION_(CLOSED|ENDED|DESTROYED)/i, title: "The server doesn't answer",
    why: "It is down or overloaded, or a firewall drops the connection.",
    now: { title: "Check the server, then the network", text: "See whether your services still reach it. If they do, a firewall or security group stops PG Vitals." },
  },
  {
    id: "ssl", test: /ssl|certificate|encryption/i, title: "The secure connection fails",
    why: "The server and PG Vitals can't agree on encryption, or a certificate has expired.",
    now: { title: "Check the certificate", text: "Look at when it expires, and at sslmode in the address." },
  },
];

export function unreachableCauses(facts: Facts): Cause[] {
  const error = String(facts.problems.monitoring_failure?.details.last_error ?? "");
  const found = CAUSES.find((c) => c.test.test(error));
  if (!found) return [];
  const direct = found.id !== "network";
  return [{
    id: found.id, title: found.title, verdict: direct ? "likely" : "possible", why: found.why,
    evidence: [
      { kind: "for", text: `The connection failed with: ${error}` },
      ...(direct ? [] : [{ kind: "unknown" as const, text: "Whether it is the server or the network. Try to connect from another place." }]),
    ],
    now: found.now,
  }];
}
