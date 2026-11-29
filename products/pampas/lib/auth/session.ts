import { createDbSessionStore } from "@codefox/shared/auth/db-session-store.ts";
import type { DbOrTx } from "@/lib/db/client";
import { sessions, users } from "@/lib/db/schema";
import type { User } from "./bootstrap";

/**
 * The session statements are `@codefox/shared/auth/db-session-store` (token
 * shape, digest and the 30-day rolling policy are `db-session`); the tables are
 * this product's. Pampas has no deactivation switch, so every row is live.
 */
const store = createDbSessionStore({ sessions, users });

export const createSession: (db: DbOrTx, userId: string, meta: { ip?: string; userAgent?: string }) => Promise<{ token: string; expiresAt: Date }> =
  store.createSession;
export const getSessionUser: (db: DbOrTx, token: string) => Promise<User | null> = store.getSessionUser;
export const destroySession: (db: DbOrTx, token: string) => Promise<void> = store.destroySession;
export { store as sessionStore };
