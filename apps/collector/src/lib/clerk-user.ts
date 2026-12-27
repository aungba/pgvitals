import { config } from "../config.js";
import { isAuthEnabled } from "../middleware/auth.js";

const MAX_PER_REQUEST = 100;

async function clerkUsers() {
  const { createClerkClient } = await import("@clerk/backend");
  return createClerkClient({ secretKey: config.clerkSecretKey }).users;
}

/**
 * Returns the user's verified email addresses, in lower case.
 * Unverified ones are left out: anyone can type in someone else's address.
 */
export async function getVerifiedEmails(clerkUserId: string): Promise<string[]> {
  if (!isAuthEnabled()) return [];
  const user = await (await clerkUsers()).getUser(clerkUserId);
  return user.emailAddresses
    .filter((e) => e.verification?.status === "verified")
    .map((e) => e.emailAddress.toLowerCase());
}

/** The main email address of each user, by Clerk user ID. Users without one are left out. */
export async function getPrimaryEmails(clerkUserIds: string[]): Promise<Map<string, string>> {
  const emails = new Map<string, string>();
  if (!isAuthEnabled()) return emails;
  const users = await clerkUsers();
  for (let i = 0; i < clerkUserIds.length; i += MAX_PER_REQUEST) {
    const { data } = await users.getUserList({ userId: clerkUserIds.slice(i, i + MAX_PER_REQUEST), limit: MAX_PER_REQUEST });
    for (const user of data) {
      const email = user.emailAddresses.find((e) => e.id === user.primaryEmailAddressId) ?? user.emailAddresses[0];
      if (email) emails.set(user.id, email.emailAddress);
    }
  }
  return emails;
}
