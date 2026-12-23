import { originFor } from "@codefox/shared/apps/registry.ts";
import { sha256Hex } from "@codefox/shared/auth/tokens.ts";
import { env, libraryFilingPeer } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";
import { ensureLinkAgent, heldLinkAgent, type LinkAgent, syncLinkKey, syncWebhook } from "./fennec-link";
import type { ApiKeyRow } from "./keys";

/**
 * `./fennec-link.ts`'s mechanism with its own agent, so a room's document is the company's and the default
 * filing rule (`products`, `../library/filing.ts`) files it. The agent is made while the key is set, or while
 * Library is paired at all (`LIBRARY_CORSAC_SECRET`), so a manager can make its key by hand under Settings. A
 * key that changed or went is revoked here, and an admin's own acts stand.
 * `LIBRARY_WEBHOOK_SECRET` becomes the agent's one webhook, to Library's `/api/webhooks/corsac`.
 */

/** `.invalid` (RFC 2606): no mailbox and no sign-in domain can ever own it. */
export const LIBRARY_AGENT_EMAIL = "library@agents.invalid";
/** Must match `WEBHOOK_EVENTS` in Library. */
const LIBRARY_EVENTS = ["document.completed", "document.voided", "document.declined", "document.expired"];
const LIBRARY: LinkAgent = { email: LIBRARY_AGENT_EMAIL, name: "Vulpes Library", keyLabel: "Vulpes Library (box link)" };

export function isLibraryLinkKey(row: ApiKeyRow): boolean {
  const key = env().LIBRARY_SERVICE_KEY;
  return !!key && row.digestSha256 === sha256Hex(key);
}

/** The box's env vouches for this agent: Admin never made it. */
export function isLibraryLinkAgent(user: { email: string; kind: string }): boolean {
  return user.kind === "agent" && user.email === LIBRARY_AGENT_EMAIL;
}

export async function ensureLibraryLink(dbx: DbOrTx): Promise<void> {
  const { LIBRARY_SERVICE_KEY: key, LIBRARY_WEBHOOK_SECRET: secret } = env();
  const origin = originFor("library", env() as unknown as Record<string, string | undefined>);
  const hook = origin && secret ? { url: `${origin.replace(/\/+$/, "")}/api/webhooks/corsac`, secret } : null;
  await dbx.transaction(async (tx) => {
    const agentId = key || hook || libraryFilingPeer() ? await ensureLinkAgent(tx, LIBRARY) : await heldLinkAgent(tx, LIBRARY);
    if (!agentId) return;
    await syncLinkKey(tx, agentId, LIBRARY, key);
    await syncWebhook(tx, agentId, hook, LIBRARY_EVENTS);
  });
}
