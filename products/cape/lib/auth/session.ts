import { isNull, ne } from "drizzle-orm";
import { createDbSessionStore } from "@codefox/shared/auth/db-session-store.ts";
import type { DbOrTx } from "@/lib/db/client";
import { sessions, users } from "@/lib/db/schema";
import type { User } from "./bootstrap";

/** A deactivated user resolves to nobody, whatever sessions survive. */
const store = createDbSessionStore({ sessions, users, live: [isNull(users.deactivatedAt), ne(users.kind, "agent")] });

export const createSession: (db: DbOrTx, userId: string, meta: { ip?: string; userAgent?: string }) => Promise<{ token: string; expiresAt: Date }> =
  store.createSession;
export const getSessionUser: (db: DbOrTx, token: string) => Promise<User | null> = store.getSessionUser;
export const destroySession: (db: DbOrTx, token: string) => Promise<void> = store.destroySession;
export { store as sessionStore };
