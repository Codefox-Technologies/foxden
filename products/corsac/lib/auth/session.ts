import { isNull } from "drizzle-orm";
import { createDbSessionStore } from "@codefox/shared/auth/db-session-store.ts";
import type { DbOrTx } from "@/lib/db/client";
import { sessions, users } from "@/lib/db/schema";
import type { User } from "./bootstrap";

/**
 * The session statements are `@codefox/shared/auth/db-session-store` (token
 * shape, digest and the 30-day rolling policy are `db-session`); the tables and
 * the live predicate are this product's. A deactivated account resolves to
 * nothing (0010): this is the single cookie-to-user seam, so the flag kills
 * every already-open browser session, not just the next sign-in.
 */
const store = createDbSessionStore({ sessions, users, live: [isNull(users.deactivatedAt)] });

export const createSession: (db: DbOrTx, userId: string, meta: { ip?: string; userAgent?: string }) => Promise<{ token: string; expiresAt: Date }> =
  store.createSession;
export const getSessionUser: (db: DbOrTx, token: string) => Promise<User | null> = store.getSessionUser;
export const destroySession: (db: DbOrTx, token: string) => Promise<void> = store.destroySession;
export { store as sessionStore };
