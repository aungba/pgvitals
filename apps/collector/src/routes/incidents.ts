import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { and, asc, desc, eq, gte, isNotNull, isNull, lte, or } from "drizzle-orm";
import { alerts, db, incidentNotes, incidents } from "@pgvitals/db";
import { analyze, optionsFor, toSaved } from "../incidents/analyze.js";
import { kindOf } from "../incidents/groups.js";
import { titleOfProblem } from "../incidents/titles.js";
import { withActivity, type IncidentRow } from "../incidents/track.js";
import type { IncidentProblems } from "../incidents/types.js";
import { getPrimaryEmails } from "../lib/clerk-user.js";
import { verifyDbOwnership } from "../lib/db-ownership.js";
import { parsePeriod } from "../lib/period.js";
import { hideErrors } from "../lib/route-errors.js";
import { authMiddleware } from "../middleware/auth.js";
import { getLimits, type PlanLimits } from "../middleware/plan-limits.js";

/* ===================================================================
   Incident Routes — problems that belong together, their cause, and
   what the team did about them
   =================================================================== */

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const MAX_LISTED = 500;
const MAX_NOTE = 4000;
const MAX_NOTES = 200;

type Params = { id: string; incidentId: string; noteId: string };
type Request = FastifyRequest<{ Params: Params; Querystring: { from?: string; to?: string; status?: string }; Body: { body?: unknown } | null }>;

/** The subscription decides which kinds it may see, as on the pages about them. */
const allowed = (groupKey: string, limits: PlanLimits) => (kindOf(groupKey) === "plan" ? limits.queryPerformanceEnabled : true);

function summary({ id, severity, title, startedAt, endedAt, lastSeenAt, cause, acknowledgedAt, acknowledgedBy, groupKey, problems }: IncidentRow) {
  return {
    id, severity, title, startedAt, endedAt, lastSeenAt, cause, acknowledgedAt, acknowledgedBy,
    kind: kindOf(groupKey), problems: Object.keys(problems as object),
  };
}

const problemList = (problems: unknown) =>
  Object.values(problems as IncidentProblems)
    .filter((p) => p.confirmed)
    .sort((a, b) => a.firstSeen.localeCompare(b.firstSeen))
    .map((p, _, all) => {
      const { current, confirmed, ...shown } = p;
      return { ...shown, title: titleOfProblem(p, all) };
    });

export default async function incidentRoutes(app: FastifyInstance): Promise<void> {
  hideErrors(app, "Failed to load incidents");
  const limitsOf = (request: Request) => getLimits(request.auth.planTier, request.auth.isTrialActive);

  const owned = async (request: Request, reply: FastifyReply) => {
    if (!UUID.test(request.params.id) || !(await verifyDbOwnership(request.params.id, request.auth.orgId))) {
      return reply.status(404).send({ error: "Database not found" });
    }
  };
  const access = { preHandler: [authMiddleware, owned] as never };

  /** The incident of the request, or null after answering that there is none. */
  async function load(request: Request, reply: FastifyReply): Promise<IncidentRow | null> {
    const { id, incidentId } = request.params;
    const [row] = UUID.test(incidentId)
      ? await db.select().from(incidents).where(and(eq(incidents.id, incidentId), eq(incidents.monitoredDbId, id), isNotNull(incidents.openedAt)))
      : [];
    if (row && allowed(row.groupKey, limitsOf(request))) return row;
    await reply.status(404).send({ error: "Incident not found" });
    return null;
  }

  /** Saved with a note, because people leave a team. */
  async function nameOf({ auth, log }: Request): Promise<string> {
    const emails = await getPrimaryEmails([auth.clerkUserId]).catch((err) => {
      log.warn({ err }, "Couldn't read an email address from Clerk");
      return new Map<string, string>();
    });
    return emails.get(auth.clerkUserId) ?? "A team member";
  }

  /** GET — those that were open at any time in the period, open ones first. ?status=open|ended */
  app.get("/api/databases/:id/incidents", access, async (request: Request, reply) => {
    const limits = limitsOf(request);
    const period = parsePeriod(request.query, limits.retentionDays);
    if ("error" in period) return reply.status(400).send(period);
    const { status } = request.query;
    const i = incidents;
    const rows = await db.select().from(i).where(and(
      eq(i.monitoredDbId, request.params.id), isNotNull(i.openedAt), lte(i.startedAt, period.to),
      or(isNull(i.endedAt), gte(i.endedAt, period.from)),
      status === "open" ? isNull(i.endedAt) : status === "ended" ? isNotNull(i.endedAt) : undefined
    )).orderBy(desc(isNull(i.endedAt)), desc(i.startedAt)).limit(MAX_LISTED + 1);
    return reply.send({ incidents: rows.slice(0, MAX_LISTED).filter((r) => allowed(r.groupKey, limits)).map(summary), complete: rows.length <= MAX_LISTED });
  });

  /** GET — everything about one. `analysis` is null, with a reason, when the data couldn't be read. */
  app.get("/api/databases/:id/incidents/:incidentId", access, async (request: Request, reply) => {
    const row = await load(request, reply);
    if (!row) return reply;
    const [notes, fired, analysis] = await Promise.all([
      db.select().from(incidentNotes).where(eq(incidentNotes.incidentId, row.id)).orderBy(asc(incidentNotes.createdAt)),
      db.select({ id: alerts.id, alertType: alerts.alertType, severity: alerts.severity, firedAt: alerts.firedAt, resolvedAt: alerts.resolvedAt })
        .from(alerts).where(eq(alerts.incidentId, row.id)).orderBy(asc(alerts.firedAt)).limit(200),
      analyze(row, optionsFor(limitsOf(request))).catch((err) => {
        request.log.error({ err, incidentId: row.id }, "Failed to analyze an incident");
        return null;
      }),
    ]);
    const { userId, role } = request.auth;
    return reply.send({
      incident: {
        ...summary(row),
        ...(analysis && { cause: toSaved(analysis) }),
        problems: problemList(row.problems),
        activity: row.activity,
      },
      alerts: fired,
      notes: notes.map((n) => ({ id: n.id, author: n.authorName, body: n.body, createdAt: n.createdAt, canDelete: n.authorId === userId || role !== "member" })),
      analysis,
    });
  });

  const setAcknowledged = (acknowledge: boolean) => async (request: Request, reply: FastifyReply) => {
    const row = await load(request, reply);
    if (!row) return reply;
    if (acknowledge && row.endedAt) return reply.status(409).send({ error: "This incident is over" });
    if (!!row.acknowledgedAt === acknowledge) return reply.send({ incident: summary(row) });
    const by = await nameOf(request);
    const now = new Date();
    const saved = await db.transaction(async (tx) => {
      const [current] = await tx.select().from(incidents).where(eq(incidents.id, row.id)).for("update");
      const [updated] = await tx.update(incidents).set({
        acknowledgedAt: acknowledge ? now : null, acknowledgedBy: acknowledge ? by : null,
        activity: withActivity(current, { at: now.toISOString(), kind: acknowledge ? "acknowledged" : "unacknowledged", text: by }),
      }).where(eq(incidents.id, row.id)).returning();
      return updated;
    });
    return reply.send({ incident: summary(saved) });
  };

  /** POST — "someone is on it". Stops reminders, but not the message that it got worse. DELETE undoes it. */
  app.post("/api/databases/:id/incidents/:incidentId/acknowledge", access, setAcknowledged(true));
  app.delete("/api/databases/:id/incidents/:incidentId/acknowledge", access, setAcknowledged(false));

  app.post("/api/databases/:id/incidents/:incidentId/notes", access, async (request: Request, reply) => {
    const row = await load(request, reply);
    if (!row) return reply;
    const body = typeof request.body?.body === "string" ? request.body.body.trim() : "";
    if (!body) return reply.status(400).send({ error: "Write something first" });
    if (body.length > MAX_NOTE) return reply.status(400).send({ error: `A note can have at most ${MAX_NOTE.toLocaleString("en-US")} characters` });
    if ((await db.$count(incidentNotes, eq(incidentNotes.incidentId, row.id))) >= MAX_NOTES) {
      return reply.status(409).send({ error: `An incident can have at most ${MAX_NOTES} notes` });
    }
    const { userId } = request.auth;
    const [note] = await db.insert(incidentNotes)
      .values({ incidentId: row.id, authorId: UUID.test(userId) ? userId : null, authorName: await nameOf(request), body }).returning();
    return reply.status(201).send({ note: { id: note.id, author: note.authorName, body: note.body, createdAt: note.createdAt, canDelete: true } });
  });

  /** DELETE — your own note, or any as an owner or admin. */
  app.delete("/api/databases/:id/incidents/:incidentId/notes/:noteId", access, async (request: Request, reply) => {
    const row = await load(request, reply);
    if (!row) return reply;
    const { noteId } = request.params;
    const [note] = UUID.test(noteId)
      ? await db.select().from(incidentNotes).where(and(eq(incidentNotes.id, noteId), eq(incidentNotes.incidentId, row.id)))
      : [];
    if (!note) return reply.status(404).send({ error: "Note not found" });
    if (note.authorId !== request.auth.userId && request.auth.role === "member") {
      return reply.status(403).send({ error: "Only owners and admins can delete the notes of others" });
    }
    await db.delete(incidentNotes).where(eq(incidentNotes.id, note.id));
    return reply.send({ success: true });
  });
}
