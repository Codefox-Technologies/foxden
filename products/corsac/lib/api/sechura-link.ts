import { sha256Hex } from "@codefox/shared/auth/tokens.ts";
import { env } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";
import { ensureLinkAgent, heldLinkAgent, type LinkAgent, syncLinkKey } from "./fennec-link";
import type { ApiKeyRow } from "./keys";

/**
 * `./fennec-link.ts`'s mechanism with its own agent, made only while the key is set. A key that changed or
 * went is revoked here, and an admin's own acts stand. No webhook: the state is read back with the key.
 */

/** `.invalid` (RFC 2606): no mailbox and no sign-in domain can ever own it. */
export const SECHURA_AGENT_EMAIL = "sechura@agents.invalid";
const SECHURA: LinkAgent = { email: SECHURA_AGENT_EMAIL, name: "Sechura Work", keyLabel: "Sechura Work (box link)" };

export function isSechuraLinkKey(row: ApiKeyRow): boolean {
  const key = env().SECHURA_SERVICE_KEY;
  return !!key && row.digestSha256 === sha256Hex(key);
}

/** The box's env vouches for this agent: Admin never made it. */
export function isSechuraLinkAgent(user: { email: string; kind: string }): boolean {
  return user.kind === "agent" && user.email === SECHURA_AGENT_EMAIL;
}

export async function ensureSechuraLink(dbx: DbOrTx): Promise<void> {
  const key = env().SECHURA_SERVICE_KEY;
  await dbx.transaction(async (tx) => {
    const agentId = key ? await ensureLinkAgent(tx, SECHURA) : await heldLinkAgent(tx, SECHURA);
    if (agentId) await syncLinkKey(tx, agentId, SECHURA, key);
  });
}
