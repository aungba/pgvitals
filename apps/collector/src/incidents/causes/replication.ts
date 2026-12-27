import { changeOf, find, timeOf, type Facts } from "../facts.js";
import { time, type Cause } from "../types.js";
import { bytes, duration, literal, num } from "../words.js";

/* ===================================================================
   Causes of WAL that piles up, and of replicas that fall behind
   =================================================================== */

function writes(facts: Facts): Cause {
  const wal = find(facts, "wal");
  const base = { id: "writes", title: "A burst of writes", why: "" };
  if (!wal || wal.result.state === "unknown") return { ...base, verdict: "unknown", evidence: [{ kind: "unknown", text: "There are too few numbers about WAL from before it began." }] };
  if (wal.result.state === "steady") return { ...base, verdict: "ruled_out", evidence: [{ kind: "against", text: `The server wrote about ${num(wal.result.before)} MB of WAL a minute the whole time.` }] };
  const { change } = wal.result;
  if (change.direction === "down") return { ...base, verdict: "ruled_out", evidence: [{ kind: "against", text: `The server wrote less than before: ${num(change.peak)} MB of WAL a minute.` }] };
  return {
    ...base, verdict: "possible",
    why: `The server went from ${num(change.before)} to ${num(change.peak)} MB of WAL a minute.`,
    evidence: [{ kind: "for", text: `WAL rose from ${num(change.before)} to ${num(change.peak)} MB a minute at ${time(timeOf(facts.slots, change.index))}.` }],
    later: { title: "Spread the writes", text: "Look for a large import, update or index build at that time, and do it in smaller steps." },
  };
}

export function slotCauses(facts: Facts): Cause[] {
  const { slot, subject: name, slots } = facts;
  if (!slot) return [];
  const kept = `It keeps ${bytes(slot.retainedBytes)} of WAL on the disk.`;
  const burst = writes(facts);
  const drop = {
    title: "Start the reader again",
    text: "The WAL is removed once it has caught up. Only if the reader is gone for good, drop the slot instead. It then can't continue where it stopped:",
    sql: `-- Only if the reader is gone for good\nSELECT pg_drop_replication_slot(${literal(name)});`,
  };
  const later = {
    title: "Limit the damage next time",
    text: "Sets how much a slot may keep, so that the disk can't fill up. A slot that needs more stops working and has to be set up again. Managed databases have it in their settings page instead:",
    sql: "ALTER SYSTEM SET max_slot_wal_keep_size = '20GB';\nSELECT pg_reload_conf();",
  };
  if (!slot.active) {
    const stopped = changeOf(facts, "active");
    const since = slot.inactiveSince ?? (stopped ? timeOf(slots, stopped.index) : null);
    return [{
      id: "reader", title: `The reader of ${name} is not connected`, verdict: "likely",
      why: `Nothing reads from this ${slot.type} slot${since ? ` since ${time(since)}` : ""}. PostgreSQL keeps every WAL file that it hasn't confirmed, until the disk is full.`,
      evidence: [
        { kind: "for", text: since ? `It had a reader until ${time(since)}.` : "It had no reader at any check." },
        { kind: "for", text: kept },
        { kind: "unknown", text: "Why the reader stopped. Its own logs will say." },
        { kind: "unknown", text: "How much disk is left. PostgreSQL can't tell." },
      ],
      now: drop, later,
    }, burst];
  }
  return [{
    id: "slow_reader", title: `The reader of ${name} is too slow`, verdict: burst.verdict === "possible" ? "possible" : "likely",
    why: `It is connected, but the server writes faster than it reads. ${kept}`,
    evidence: [
      { kind: "for", text: "Its reader is connected." },
      { kind: "for", text: kept },
      ...(burst.verdict === "ruled_out" ? [{ kind: "for" as const, text: "The server doesn't write more than before, so the reader got slower." }] : []),
      { kind: "unknown", text: "Why it is slow. Look at its own load and network." },
    ],
    now: { title: "Look at the reader", text: "Check its logs, its CPU and the target that it writes to." }, later,
  }, burst.verdict === "possible" ? { ...burst, verdict: "likely" } : burst];
}

export function replicaCauses(facts: Facts): Cause[] {
  const { replica: r, subject: name } = facts;
  if (!r) return [];
  const burst = writes(facts);
  if (r.state !== "streaming") {
    return [{
      id: "not_streaming", title: `${name} doesn't copy live`, verdict: "likely",
      why: `Its state is "${r.state}" instead of "streaming".${r.state === "catchup" ? " It was disconnected and is catching up." : ""}`,
      evidence: [
        { kind: "for", text: `The server reports the state "${r.state}".` },
        { kind: "for", text: `${bytes(r.byteLag)} are still to copy.` },
        { kind: "unknown", text: "Why. The log of the replica will say." },
      ],
      now: r.state === "catchup"
        ? { title: "Wait, and watch it catch up", text: "It is fine once the amount still to copy goes down. Don't send reads there until then." }
        : { title: "Look at the replica", text: "Check that it runs, and read its log. Don't send reads there until it streams again." },
    }, burst];
  }
  // Written there but not applied: the replica is busy. Not even written: the way there is slow
  const known = r.writeLagMs !== null && r.replayLagMs !== null;
  const applying = known && r.replayLagMs! > 2 * r.writeLagMs!;
  const share = known ? `It takes ${duration(r.writeLagMs! / 1000)} to receive changes and ${duration(r.replayLagMs! / 1000)} to apply them.` : null;
  const bursting = burst.verdict === "possible";
  return [{
    id: "slow_replay", title: `${name} is slow at applying changes`,
    verdict: !known ? "unknown" : applying ? (bursting ? "possible" : "likely") : "ruled_out",
    why: applying ? `The changes arrive, but ${name} doesn't apply them fast enough. Often a long query there holds them back.` : "",
    evidence: [
      share ? { kind: applying ? "for" : "against", text: share } : { kind: "unknown", text: "The server didn't report where the time goes." },
      ...(applying ? [{ kind: "unknown" as const, text: "What the replica is busy with. PG Vitals only sees this server." }] : []),
    ],
    ...(applying && { now: { title: "Look for long queries on the replica", text: "Run this on the replica:", sql: "SELECT pid, now() - query_start AS runs_for, left(query, 100) AS query\nFROM pg_stat_activity\nWHERE state = 'active'\nORDER BY 2 DESC NULLS LAST;" } }),
    ...(applying && { later: { title: "Stop it from coming back", text: "Move long reports to another replica, or lower max_standby_streaming_delay there, so that they are cancelled instead of holding changes back." } }),
  }, {
    id: "network", title: "A slow network, or a slow disk on the replica",
    verdict: !known ? "unknown" : applying ? "ruled_out" : bursting ? "possible" : "likely",
    why: known && !applying ? `Changes already take long to arrive at ${name}.` : "",
    evidence: [share ? { kind: applying ? "against" : "for", text: share } : { kind: "unknown", text: "The server didn't report where the time goes." }],
  }, bursting ? { ...burst, verdict: "likely" } : burst];
}
