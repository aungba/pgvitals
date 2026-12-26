/**
 * Stands in for @clerk/backend (see vitest.integration.config.ts).
 * A token is just the session claims as JSON.
 */
type ClerkEmail = { emailAddress: string; verification: { status: string } | null };

/** Email addresses Clerk would return for each user ID. */
export const clerkEmails = new Map<string, ClerkEmail[]>();

export const verified = (emailAddress: string): ClerkEmail => ({
  emailAddress,
  verification: { status: "verified" },
});
export const unverified = (emailAddress: string): ClerkEmail => ({
  emailAddress,
  verification: { status: "unverified" },
});

export const verifyToken = async (token: string) => JSON.parse(token);

export const createClerkClient = () => ({
  users: {
    getUser: async (id: string) => ({ emailAddresses: clerkEmails.get(id) ?? [] }),
  },
});
