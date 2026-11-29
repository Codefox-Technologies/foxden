import { originFor } from "@codefox/shared/apps/registry.ts";
import { sha256Hex } from "@codefox/shared/auth/tokens.ts";
import { env, libraryFilingPeer } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";
import { ensureLinkAgent, heldLinkAgent, type LinkAgent, syncLinkKey, syncWebhook } from "./fennec-link";
import type { ApiKeyRow } from "./keys";

/**
 * The Library link: Fennec's mechanism (`./fennec-link.ts`) for Vulpes Library, made true in the database at every
 * worker start.
 *
 * `LIBRARY_SERVICE_KEY` is the `csk_` key Library holds as CORSAC_API_KEY (`foxden init` and `foxden link set` write
 * both ends, `library->corsac`). It acts as a Vulpes Library agent, so a room's document is the company's: it reads
 * the templates the organisation shares, and the default filing rule (`products`, `../library/filing.ts`) files it in
 * Library. Before it, Library held a person's key, the room's NDA was that person's, and it was never filed
 * (soft-launch test).
 *
 * The agent is made while the key is set, or while Library is paired at all (`LIBRARY_CORSAC_SECRET`), so a
 * manager can make its key under Settings, API keys, on a box whose Library key was set by hand. A key that changed or
 * went is revoked here, and an admin's own acts stand, as for Fennec.
 *
 * `LIBRARY_WEBHOOK_SECRET` (`corsac-webhook->library`, Library's CORSAC_WEBHOOK_SECRET) becomes the agent's webhook to
 * Library's `/api/webhooks/corsac`, found by Library's origin, so a room's signed document opens it in seconds rather
 * than on Library's reconcile timer. Library registers none through its key, so the agent's one webhook is the link's.
 */

/** `.invalid` (RFC 2606): no mailbox, and no sign-in domain, can ever own it. */
export const LIBRARY_AGENT_EMAIL = "library@agents.invalid";
/** What Library's `/api/webhooks/corsac` follows (its `WEBHOOK_EVENTS`). */
const LIBRARY_EVENTS = ["document.completed", "document.voided", "document.declined", "document.expired"];
const LIBRARY: LinkAgent = { email: LIBRARY_AGENT_EMAIL, name: "Vulpes Library", keyLabel: "Vulpes Library (box link)" };

/** Whether this row is the key the box's env names now. */
export function isLibraryLinkKey(row: ApiKeyRow): boolean {
  const key = env().LIBRARY_SERVICE_KEY;
  return !!key && row.digestSha256 === sha256Hex(key);
}

/** Whether this user is the link's agent: the box's env vouches for it, as for Fennec's (Admin never made it). */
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
