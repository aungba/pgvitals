import type { Role, TeamMember } from "./api";

export const ROLES: { key: Exclude<Role, "owner">; label: string; text: string }[] = [
  { key: "member", label: "Member", text: "sees everything, changes nothing" },
  { key: "admin", label: "Admin", text: "also adds databases, changes alerts and invites people" },
];
export const roleLabel = (role: Role) => (role === "owner" ? "Owner" : ROLES.find((r) => r.key === role)!.label);

/** For the inviter to send: PG Vitals itself sends no emails to people. */
export const invitationText = (organization: string, email: string, origin: string) =>
  `I invited you to ${organization} on PG Vitals, which watches our PostgreSQL databases.
Sign in with ${email}, or create an account with it, and accept the invitation:
${origin}/sign-up`;

export const canChangeRole = (you: Role, person: TeamMember) => you === "owner" && person.role !== "owner";
export const canRemove = (you: Role, person: TeamMember) => you !== "member" && person.role !== "owner" && !person.you;
