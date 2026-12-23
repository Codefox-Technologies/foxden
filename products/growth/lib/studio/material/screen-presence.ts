import { cookies } from "next/headers";
import { eq } from "drizzle-orm";
import { adminHome } from "@codefox/shared/access/directory.ts";
import { inboxSourceFromEnv } from "@codefox/shared/notifications/inbox-http.ts";
import { sessionDigest } from "@codefox/shared/auth/db-session.ts";
import type { SuitePresence } from "@codefox/shared/contracts/suite-graph.ts";
import { SESSION_COOKIE } from "@/lib/auth/cookies";
import { getDb } from "@/lib/db/client";
import { sessions } from "@/lib/db/schema";

/** Nothing for a password sign-in, which reads nothing from other products. */
/** Null while Admin is not connected (then nothing is read as anyone). */
export function adminSighting(env: Record<string, string | undefined> = process.env): { inbox: string; admin: string | null } | null {
  const source = inboxSourceFromEnv(env);
  return source.suite ? { inbox: source.list, admin: adminHome(env) } : null;
}

export async function screenPresence(): Promise<SuitePresence | undefined> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return undefined;
  const [row] = await getDb().select({ sid: sessions.codefoxSid }).from(sessions).where(eq(sessions.id, sessionDigest(token))).limit(1);
  return row?.sid ? { kind: "session", sid: row.sid } : undefined;
}
