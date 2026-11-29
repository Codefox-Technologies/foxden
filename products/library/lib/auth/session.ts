import { eq, isNull } from "drizzle-orm";
import { createDbSessionStore } from "@codefox/shared/auth/db-session-store.ts";
import type { DbOrTx } from "@/lib/db/client";
import { sessions, users } from "@/lib/db/schema";

export type User = typeof users.$inferSelect;

/**
 * Sessions on `sessions` (0001): the statements are `@codefox/shared/auth/db-session-store` (token
 * shape, digest and the 30-day rolling policy are `db-session`); the tables and the live predicate are
 * Library's. The single cookie-to-user seam, so a deactivated account (and an agent, which never signs
 * in) resolves to nothing in every browser it is open in, not only at its next sign-in.
 */
const store = createDbSessionStore({ sessions, users, live: [isNull(users.deactivatedAt), eq(users.kind, "person")] });

export const createSession: (db: DbOrTx, userId: string, meta: { ip?: string; userAgent?: string }) => Promise<{ token: string; expiresAt: Date }> =
  store.createSession;
export const getSessionUser: (db: DbOrTx, token: string) => Promise<User | null> = store.getSessionUser;
/** Signs a person out everywhere: deactivation, and a password set through a link. */
export const destroyUserSessions: (db: DbOrTx, userId: string) => Promise<void> = store.destroyUserSessions;
export { store as sessionStore };
