import { and, eq } from "drizzle-orm";
import { sha256Hex } from "@codefox/shared/auth/tokens.ts";
import { env } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { ensureLinkAgent, heldLinkAgent, type LinkAgent, syncLinkKey } from "./fennec-link";
import type { ApiKeyRow } from "./keys";

/**
 * `./fennec-link.ts`'s mechanism with its own agent, made only while the key is set. A key that changed or
 * went is revoked here, and an admin's own acts stand. No webhook: the state is read back with the key.
 */

/** `.invalid` (RFC 2606): no mailbox and no sign-in domain can ever own it. */
export const GROWTH_AGENT_EMAIL = "growth@agents.invalid";
const GROWTH: LinkAgent = { email: GROWTH_AGENT_EMAIL, name: "Swift Growth", keyLabel: "Swift Growth (box link)", formerKeyLabels: ["Foxden Growth (box link)"] };
/** Renamed once, so People shows one name. */
const FORMER_AGENT_NAME = "Foxden Growth";

export function isGrowthLinkKey(row: ApiKeyRow): boolean {
  const key = env().GROWTH_SERVICE_KEY;
  return !!key && row.digestSha256 === sha256Hex(key);
}

/** The box's env vouches for this agent: Admin never made it. */
export function isGrowthLinkAgent(user: { email: string; kind: string }): boolean {
  return user.kind === "agent" && user.email === GROWTH_AGENT_EMAIL;
}

export async function ensureGrowthLink(dbx: DbOrTx): Promise<void> {
  const key = env().GROWTH_SERVICE_KEY;
  await dbx.transaction(async (tx) => {
    const agentId = key ? await ensureLinkAgent(tx, GROWTH) : await heldLinkAgent(tx, GROWTH);
    if (!agentId) return;
    await tx.update(users).set({ name: GROWTH.name }).where(and(eq(users.id, agentId), eq(users.name, FORMER_AGENT_NAME)));
    await syncLinkKey(tx, agentId, GROWTH, key);
  });
}
