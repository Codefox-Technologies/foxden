import { cookies } from "next/headers";
import { sql } from "drizzle-orm";
import { sessionDigest } from "@codefox/shared/auth/db-session.ts";
import type { SuitePresence } from "@codefox/shared/contracts/suite-graph.ts";
import { SESSION_COOKIE } from "@/lib/auth/session";
import { one, withReadSnapshot } from "@/lib/db/tx";

/**
 * The suite session (Admin's `sid`) the Codefox sign-in left on this browser's session; nothing for any
 * other sign-in, which reads nothing from another product.
 */
export async function screenPresence(): Promise<SuitePresence | undefined> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return undefined;
  const row = await withReadSnapshot((tx) => one<{ codefox_sid: string | null }>(tx, sql`
    SELECT codefox_sid FROM session WHERE id = ${sessionDigest(token)} AND expires_at > now()`));
  return row?.codefox_sid ? { kind: "session", sid: row.codefox_sid } : undefined;
}
