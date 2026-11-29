import { eq } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { numbers } from "@/lib/db/schema/scope";
import { isE164 } from "./e164";

/**
 * Who does this call belong to? (`05` v3 OB-4, OB-5; `06` r2 OBS-2, OBS-3.)
 *
 * The rule is a prohibition before it is a lookup: **an adapter MUST NOT guess
 * a tenant or a client.** Only three things may attribute provider input — a
 * binding on an id we minted, the inbound-number → client mapping, or a later
 * inventory that binds the resource. For an unsolicited inbound call the only
 * one available is the number map.
 *
 * An unknown number therefore attributes to **no client**, and the call takes
 * the out-of-domain fallback (`00` §2.4). It does not fall back to a default
 * tenant, the first tenant, or the only tenant on a single-tenant install —
 * each of those is a guess, and a guess here puts one client's call into
 * another client's state, metrics, API, MCP and UI.
 */

export type Attribution =
  | { state: "attributed"; numberId: string; tenantId: string; clientId: string; label: string; greeting: string | null }
  /** No mapping. The observation is quarantined and the call takes the fallback. */
  | { state: "unattributed"; reason: "unknown_number" | "malformed_number" };

/**
 * E.164, strictly (`./e164`).
 *
 * Checked before the lookup so a malformed value is distinguishable from a
 * genuinely unmapped one. Both are unattributed and neither reaches a tenant,
 * but they mean different things to an operator: `unknown_number` is a number
 * somebody should map, `malformed_number` is a delivery that did not carry a
 * usable destination at all.
 */
export { isE164 };

/**
 * The `To` of an inbound call → the client it belongs to.
 *
 * Matched exactly against the stored E.164. No normalisation beyond trimming:
 * rewriting a destination to make it match is how a call reaches the wrong
 * client, and a number that needs normalising to be found is a number that was
 * provisioned wrong.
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
