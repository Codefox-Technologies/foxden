import { isNull, ne } from "drizzle-orm";
import { createDbSessionStore } from "@codefox/shared/auth/db-session-store.ts";
import type { DbOrTx } from "@/lib/db/client";
import { sessions, users } from "@/lib/db/schema";
import type { User } from "./bootstrap";

/**
 * The session statements are `@codefox/shared/auth/db-session-store` (30 days,
 * renewed when under 15 are left). Cape used to re-derive the token, digest and
 * TTL by hand; the shared ones are the same
 * bytes (`ses_` + `newToken()`, its bare SHA-256 as the row id), so no live
 * session moved. A deactivated user (0014) resolves to nobody, whatever
 * sessions survive.
 */
const store = createDbSessionStore({ sessions, users, live: [isNull(users.deactivatedAt), ne(users.kind, "agent")] });

export const createSession: (db: DbOrTx, userId: string, meta: { ip?: string; userAgent?: string }) => Promise<{ token: string; expiresAt: Date }> =
  store.createSession;
export const getSessionUser: (db: DbOrTx, token: string) => Promise<User | null> = store.getSessionUser;
export const destroySession: (db: DbOrTx, token: string) => Promise<void> = store.destroySession;
export { store as sessionStore };
