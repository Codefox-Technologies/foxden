import { eq } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { numbers } from "@/lib/db/schema/scope";
import { isE164 } from "./e164";

/**
 * Never guess a tenant or a client. An unknown number attributes to no client: not to a default tenant, nor to the
 * only one, because a guess puts one client's call into another client's state.
 */

export type Attribution =
  | { state: "attributed"; numberId: string; tenantId: string; clientId: string; label: string; greeting: string | null }
  /** No mapping. The observation is quarantined and the call takes the fallback. */
  | { state: "unattributed"; reason: "unknown_number" | "malformed_number" };

/**
 * Checked before the lookup so a malformed value is told from an unmapped one: `unknown_number` is a number somebody
 * should map.
 */
export { isE164 };

/**
 * Matched exactly. No normalisation beyond trimming: rewriting a destination to make it match is how a call reaches
 * the wrong client.
 */
export async function attributeInboundNumber(to: string | null | undefined): Promise<Attribution> {
  const dialled = (to ?? "").trim();
  if (!isE164(dialled)) return { state: "unattributed", reason: "malformed_number" };

  const [row] = await db
    .select({
      id: numbers.id,
      tenantId: numbers.tenantId,
      clientId: numbers.clientId,
      label: numbers.label,
      greeting: numbers.greeting,
    })
    .from(numbers)
    .where(eq(numbers.e164, dialled))
    .limit(1);

  if (!row) return { state: "unattributed", reason: "unknown_number" };

  return {
    state: "attributed",
    numberId: row.id,
    tenantId: row.tenantId,
    clientId: row.clientId,
    label: row.label,
    greeting: row.greeting,
  };
}
