import { config } from "../config.js";
import { isAuthEnabled } from "../middleware/auth.js";

/**
 * Returns the user's verified email addresses, in lower case.
 * Unverified ones are left out: anyone can type in someone else's address.
 */
export async function getVerifiedEmails(clerkUserId: string): Promise<string[]> {
  if (!isAuthEnabled()) return [];
  const { createClerkClient } = await import("@clerk/backend");
  const user = await createClerkClient({ secretKey: config.clerkSecretKey }).users.getUser(clerkUserId);
  return user.emailAddresses
    .filter((e) => e.verification?.status === "verified")
    .map((e) => e.emailAddress.toLowerCase());
}
