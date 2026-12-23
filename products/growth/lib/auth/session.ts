import { eq } from "drizzle-orm";
import { createDbSessionStore } from "@codefox/shared/auth/db-session-store.ts";
import type { DbOrTx } from "@/lib/db/client";
import { sessions, users } from "@/lib/db/schema";

export type User = typeof users.$inferSelect;

/** An agent never signs in, so a session that names one resolves to nobody. */
const store = createDbSessionStore({ sessions, users, live: [eq(users.kind, "person")] });

export const createSession: (db: DbOrTx, userId: string, meta: { ip?: string; userAgent?: string }) => Promise<{ token: string; expiresAt: Date }> =
  store.createSession;
export const getSessionUser: (db: DbOrTx, token: string) => Promise<User | null> = store.getSessionUser;
export { store as sessionStore };
