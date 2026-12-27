import type { FastifyInstance } from "fastify";
import { db, monitoredDatabases, organizations, users } from "@pgvitals/db";
import { and, eq, inArray, isNull, ne } from "drizzle-orm";
import { authMiddleware } from "../middleware/auth.js";
import { getPrimaryEmails, getVerifiedEmails } from "../lib/clerk-user.js";

/* ===================================================================
   Organization & Team Management Routes — Multi-tenancy
   =================================================================== */

/** Someone who signed in without an invitation is saved with this instead of an address. */
const PLACEHOLDER = "@clerk.user";
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export default async function orgRoutes(app: FastifyInstance): Promise<void> {
  /**
   * GET /api/org — Get current organization details.
   */
  app.get("/api/org", { preHandler: [authMiddleware] }, async (request, reply) => {
    try {
      const [org] = await db
        .select()
        .from(organizations)
        .where(eq(organizations.id, request.auth.orgId))
        .limit(1);

      if (!org) {
        return reply.status(404).send({ error: "Organization not found" });
      }

      return reply.send({
        org: {
          id: org.id,
          name: org.name,
          planTier: org.planTier,
          createdAt: org.createdAt.toISOString(),
        },
        // Of the person who asks: the page shows only what they can change
        role: request.auth.role,
      });
    } catch (err) {
      request.log.error({ err }, "Failed to get organization");
      return reply.status(500).send({ error: "Failed to get organization" });
    }
  });

  /**
   * PUT /api/org — Update organization name.
   */
  app.put<{ Body: { name: string } }>(
    "/api/org",
    { preHandler: [authMiddleware] },
    async (request, reply) => {
      try {
        const { name } = request.body;
        if (!name?.trim()) {
          return reply.status(400).send({ error: "name is required" });
        }

        // Only owners/admins can update org
        if (request.auth.role === "member") {
          return reply.status(403).send({ error: "Insufficient permissions" });
        }

        const [updated] = await db
          .update(organizations)
          .set({ name: name.trim() })
          .where(eq(organizations.id, request.auth.orgId))
          .returning();

        return reply.send({
          org: {
            id: updated.id,
            name: updated.name,
            planTier: updated.planTier,
          },
        });
      } catch (err) {
        request.log.error({ err }, "Failed to update organization");
        return reply.status(500).send({ error: "Failed to update organization" });
      }
    }
  );

  /**
   * GET /api/org/members — The people of the organization, and open invitations.
   * `email` is null when Clerk, which has the address, can't be reached.
   */
  app.get("/api/org/members", { preHandler: [authMiddleware] }, async (request, reply) => {
    try {
      const members = await db.select().from(users).where(eq(users.orgId, request.auth.orgId)).orderBy(users.createdAt);
      const unknown = members.flatMap((m) => (m.clerkUserId && m.email.endsWith(PLACEHOLDER) ? [m.clerkUserId] : []));
      const emails = unknown.length
        ? await getPrimaryEmails(unknown).catch((err) => {
            request.log.warn({ err }, "Couldn't read email addresses from Clerk");
            return new Map<string, string>();
          })
        : new Map<string, string>();

      return reply.send({
        members: members.map((m) => ({
          id: m.id,
          email: m.email.endsWith(PLACEHOLDER) ? (emails.get(m.clerkUserId ?? "") ?? null) : m.email,
          role: m.role,
          // An owner is never invited. Without Clerk, the only one has no account to link
          invited: !m.clerkUserId && m.role !== "owner",
          you: m.id === request.auth.userId,
          createdAt: m.createdAt.toISOString(),
        })),
      });
    } catch (err) {
      request.log.error({ err }, "Failed to list members");
      return reply.status(500).send({ error: "Failed to list members" });
    }
  });

  /**
   * POST /api/org/members — Invite a new team member.
   */
  app.post<{ Body: { email: string; role?: "admin" | "member" } }>(
    "/api/org/members",
    { preHandler: [authMiddleware] },
    async (request, reply) => {
      try {
        const { email, role = "member" } = request.body;
        if (!email?.trim()) {
          return reply.status(400).send({ error: "email is required" });
        }
        if (!EMAIL.test(email.trim())) {
          return reply.status(400).send({ error: "This is not an email address" });
        }
        if (role !== "admin" && role !== "member") {
          return reply.status(400).send({ error: "role must be 'admin' or 'member'" });
        }

        // Only owners/admins can invite
        if (request.auth.role === "member") {
          return reply.status(403).send({ error: "Insufficient permissions" });
        }

        // Enforce team member limits per plan tier
        // Spec §3: Free/Pro = 1 member, Team = unlimited
        const maxMembers = request.auth.planTier === "team" ? Infinity : 1;
        const existingMembers = await db
          .select({ id: users.id })
          .from(users)
          .where(eq(users.orgId, request.auth.orgId));

        if (existingMembers.length >= maxMembers) {
          return reply.status(403).send({
            error: `Your ${request.auth.planTier} plan allows up to ${maxMembers} team member(s). Upgrade to Team to invite more.`,
            code: "TEAM_LIMIT_EXCEEDED",
            currentCount: existingMembers.length,
            limit: maxMembers,
          });
        }

        // An address can only belong to one organization at a time
        const [existing] = await db
          .select({ orgId: users.orgId })
          .from(users)
          .where(eq(users.email, email.trim().toLowerCase()))
          .limit(1);

        if (existing) {
          return reply.status(409).send({
            error:
              existing.orgId === request.auth.orgId
                ? "User already exists in this organization"
                : "This person already belongs to, or has been invited to, another organization",
          });
        }

        const [newUser] = await db
          .insert(users)
          .values({
            orgId: request.auth.orgId,
            email: email.trim().toLowerCase(),
            role,
          })
          .returning();

        return reply.status(201).send({
          member: {
            id: newUser.id,
            email: newUser.email,
            role: newUser.role,
            createdAt: newUser.createdAt.toISOString(),
          },
        });
      } catch (err) {
        request.log.error({ err }, "Failed to invite member");
        return reply.status(500).send({ error: "Failed to invite member" });
      }
    }
  );

  /**
   * PUT /api/org/members/:memberId — Update a member's role.
   */
  app.put<{ Params: { memberId: string }; Body: { role: "admin" | "member" } }>(
    "/api/org/members/:memberId",
    { preHandler: [authMiddleware] },
    async (request, reply) => {
      try {
        const { memberId } = request.params;
        const { role } = request.body;

        if (!role || !["admin", "member"].includes(role)) {
          return reply.status(400).send({ error: "role must be 'admin' or 'member'" });
        }

        // Only owners can change roles
        if (request.auth.role !== "owner") {
          return reply.status(403).send({ error: "Only owners can change roles" });
        }

        // Verify member belongs to this org
        const [member] = await db
          .select()
          .from(users)
          .where(and(eq(users.id, memberId), eq(users.orgId, request.auth.orgId)))
          .limit(1);

        if (!member) {
          return reply.status(404).send({ error: "Member not found" });
        }

        if (member.role === "owner") {
          return reply.status(400).send({ error: "Cannot change owner's role" });
        }

        const [updated] = await db
          .update(users)
          .set({ role })
          .where(eq(users.id, memberId))
          .returning();

        return reply.send({
          member: {
            id: updated.id,
            email: updated.email,
            role: updated.role,
          },
        });
      } catch (err) {
        request.log.error({ err }, "Failed to update member role");
        return reply.status(500).send({ error: "Failed to update member role" });
      }
    }
  );

  /**
   * DELETE /api/org/members/:memberId — Remove a team member.
   */
  app.delete<{ Params: { memberId: string } }>(
    "/api/org/members/:memberId",
    { preHandler: [authMiddleware] },
    async (request, reply) => {
      try {
        const { memberId } = request.params;

        // Only owners/admins can remove members
        if (request.auth.role === "member") {
          return reply.status(403).send({ error: "Insufficient permissions" });
        }

        // Can't remove yourself
        if (memberId === request.auth.userId) {
          return reply.status(400).send({ error: "Cannot remove yourself" });
        }

        // Verify member belongs to this org and isn't the owner
        const [member] = await db
          .select()
          .from(users)
          .where(and(eq(users.id, memberId), eq(users.orgId, request.auth.orgId)))
          .limit(1);

        if (!member) {
          return reply.status(404).send({ error: "Member not found" });
        }

        if (member.role === "owner") {
          return reply.status(400).send({ error: "Cannot remove the owner" });
        }

        await db.delete(users).where(eq(users.id, memberId));

        return reply.send({ success: true });
      } catch (err) {
        request.log.error({ err }, "Failed to remove member");
        return reply.status(500).send({ error: "Failed to remove member" });
      }
    }
  );

  // An invite is a users row that no Clerk account is linked to yet
  const pendingInviteFor = (emails: string[]) =>
    and(isNull(users.clerkUserId), inArray(users.email, emails));

  /**
   * GET /api/invitations — Pending invites for the signed-in person.
   */
  app.get("/api/invitations", { preHandler: [authMiddleware] }, async (request, reply) => {
    try {
      const emails = await getVerifiedEmails(request.auth.clerkUserId);
      if (emails.length === 0) return reply.send({ invitations: [] });

      const invitations = await db
        .select({ id: users.id, organizationName: organizations.name, role: users.role })
        .from(users)
        .innerJoin(organizations, eq(organizations.id, users.orgId))
        .where(pendingInviteFor(emails));

      return reply.send({ invitations });
    } catch (err) {
      request.log.error({ err }, "Failed to list invitations");
      return reply.status(500).send({ error: "Failed to list invitations" });
    }
  });

  /**
   * POST /api/invitations/:id/accept — Move the signed-in person into the inviting organization.
   */
  app.post<{ Params: { id: string } }>(
    "/api/invitations/:id/accept",
    { preHandler: [authMiddleware] },
    async (request, reply) => {
      try {
        const { clerkUserId } = request.auth;
        const emails = await getVerifiedEmails(clerkUserId);
        if (emails.length === 0) return reply.status(404).send({ error: "Invitation not found" });

        const result = await db.transaction(async (tx) => {
          const [invite] = await tx
            .select({ id: users.id })
            .from(users)
            .where(and(eq(users.id, request.params.id), pendingInviteFor(emails)))
            .for("update");
          if (!invite) return "not_found";

          const [current] = await tx.select().from(users).where(eq(users.clerkUserId, clerkUserId)).for("update");
          if (current) {
            if (current.role === "owner") {
              const [org] = await tx.select().from(organizations).where(eq(organizations.id, current.orgId));
              const databases = await tx
                .select({ id: monitoredDatabases.id })
                .from(monitoredDatabases)
                .where(eq(monitoredDatabases.orgId, current.orgId))
                .limit(1);
              const others = await tx
                .select({ id: users.id })
                .from(users)
                .where(and(eq(users.orgId, current.orgId), ne(users.id, current.id)))
                .limit(1);
              if (org.stripeSubscriptionId || databases.length || others.length) return "owns_organization";
            }
            // The invite row replaces this one; a Clerk account can only have one
            await tx.delete(users).where(eq(users.id, current.id));
          }
          await tx.update(users).set({ clerkUserId }).where(eq(users.id, invite.id));
          return "accepted";
        });

        if (result === "not_found") return reply.status(404).send({ error: "Invitation not found" });
        if (result === "owns_organization") {
          return reply.status(409).send({
            error:
              "You own an organization that is still in use. Remove its databases and members and cancel its subscription before joining another one.",
            code: "OWNS_ORGANIZATION",
          });
        }
        return reply.send({ success: true });
      } catch (err) {
        request.log.error({ err }, "Failed to accept invitation");
        return reply.status(500).send({ error: "Failed to accept invitation" });
      }
    }
  );

  /**
   * POST /api/invitations/:id/decline — Delete an invite addressed to the signed-in person.
   */
  app.post<{ Params: { id: string } }>(
    "/api/invitations/:id/decline",
    { preHandler: [authMiddleware] },
    async (request, reply) => {
      try {
        const emails = await getVerifiedEmails(request.auth.clerkUserId);
        const deleted = emails.length
          ? await db
              .delete(users)
              .where(and(eq(users.id, request.params.id), pendingInviteFor(emails)))
              .returning({ id: users.id })
          : [];
        if (deleted.length === 0) return reply.status(404).send({ error: "Invitation not found" });
        return reply.send({ success: true });
      } catch (err) {
        request.log.error({ err }, "Failed to decline invitation");
        return reply.status(500).send({ error: "Failed to decline invitation" });
      }
    }
  );
}
