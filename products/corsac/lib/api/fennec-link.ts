import { sha256Hex } from "@codefox/shared/auth/tokens.ts";
import { and, eq } from "drizzle-orm";
import { recordAdminEvent } from "@/lib/auth/agents";
import { provisionAgent } from "@/lib/auth/invite";
import { env } from "@/lib/config/env";
import { decryptSecret, encryptSecret } from "@/lib/crypto/secretbox";
import type { DbOrTx } from "@/lib/db/client";
import { apiKeys, users, webhooks } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { FENNEC_AGENT_EMAIL } from "@/lib/suite/may-leave";
import { type ApiKeyRow, revokeApiKey } from "./keys";

/**
 * The Fennec link: what `foxden init` and `foxden link set` wrote into `.env`,
 * made true in the database at every worker start.
 *
 * `FENNEC_SERVICE_KEY` is the `csk_` key Fennec holds as CORSAC_API_KEY. A key
 * acts as its creator, and only an agent's key reads the templates the
 * organisation shares, so the key needs an agent: this one is made here rather
 * than by Admin's invitation, on the box operator's authority, clamped and
 * audited like any other. `FENNEC_ACTIVITY_WEBHOOK_*` become the webhook that
 * brings Fennec a signer's opens and signatures.
 *
 * The env is the truth, so a value that changed or went has what it replaced
 * revoked here. An admin's own acts stand: a key revoked on Settings stays
 * revoked while the env still names it, and the agent stays switched off. A
 * webhook paused on Settings stays paused. Keys an admin minted for this agent
 * by hand are not the link's and are left alone. With none of the three set and
 * no such agent, this is one read and no write.
 *
 * Library's key is the same mechanism with its own agent (`./library-link.ts`), through the helpers exported here.
 */

export { FENNEC_AGENT_EMAIL };
const KEY_LABEL = "Fennec (box link)";
/**
 * What Fennec's `/api/webhooks/corsac/activity` reads. `document.completed` travels on the suite event bridge. A view
 * or a signature is a timeline line; any other event on paper Fennec drew has it read again from Corsac, so a decline,
 * a void or an expiry shows on the deal in seconds, not at the 03:30 sync (journeys: a decline took the night).
 */
const EVENTS = ["recipient.viewed", "recipient.signed", "document.sent", "document.declined", "recipient.declined",
  "document.voided", "document.expired"];
const VIA = "foxden_link";

/** Whether this row is the key the box's env names now. */
export function isFennecLinkKey(row: ApiKeyRow): boolean {
  const key = env().FENNEC_SERVICE_KEY;
  return !!key && row.digestSha256 === sha256Hex(key);
}

/**
 * Whether this user is the link's agent. Admin never made it, so Admin's access
 * feed holds no grant for it and would refuse every key it holds: the box's env
 * vouches for it instead, the box link's key and any key an admin mints for it
 * under Settings alike (such a key was refused at once as "owner is
 * switched off"). Switching the agent off on Settings still stops them all.
 */
export function isFennecLinkAgent(user: { email: string; kind: string }): boolean {
  return user.kind === "agent" && user.email === FENNEC_AGENT_EMAIL;
}

/** A box link's agent: its fixed address, its name, and the label of the key the link keeps for it. */
export interface LinkAgent {
  email: string;
  name: string;
  keyLabel: string;
}

const FENNEC: LinkAgent = { email: FENNEC_AGENT_EMAIL, name: "Fennec", keyLabel: KEY_LABEL };

export async function ensureFennecLink(dbx: DbOrTx): Promise<void> {
  const { FENNEC_SERVICE_KEY: key, FENNEC_ACTIVITY_WEBHOOK_URL: url, FENNEC_ACTIVITY_WEBHOOK_SECRET: secret } = env();
  const hook = url && secret ? { url, secret } : null;
  await dbx.transaction(async (tx) => {
    const agentId = key || hook ? await ensureLinkAgent(tx, FENNEC) : await heldLinkAgent(tx, FENNEC);
    if (!agentId) return;
    await syncLinkKey(tx, agentId, FENNEC, key);
    await syncWebhook(tx, agentId, hook);
  });
}

export async function heldLinkAgent(tx: DbOrTx, who: LinkAgent): Promise<string | null> {
  const [row] = await tx
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.email, who.email), eq(users.kind, "agent")))
    .limit(1);
  return row?.id ?? null;
}

export async function ensureLinkAgent(tx: DbOrTx, who: LinkAgent): Promise<string> {
  const made = await provisionAgent(tx, { email: who.email, role: "member", name: who.name, via: VIA });
  if (!made.externalUserId) throw new Error(`${who.email} is not an agent's address here`);
  return made.externalUserId;
}

/** The link's key, kept to what the env names: the one it replaced revoked, a new one stored by its digest. */
export async function syncLinkKey(tx: DbOrTx, agentId: string, who: LinkAgent, key: string | undefined): Promise<void> {
  const digest = key ? sha256Hex(key) : null;
  const held = await tx
    .select({ id: apiKeys.id, digest: apiKeys.digestSha256, revokedAt: apiKeys.revokedAt })
    .from(apiKeys)
    .where(and(eq(apiKeys.createdBy, agentId), eq(apiKeys.label, who.keyLabel)));
  for (const row of held) {
    if (row.digest === digest || row.revokedAt) continue;
    await revokeApiKey(tx, row.id);
    await recordAdminEvent(tx, {
      actorUserId: null,
      action: "api_key.revoked_for_agent",
      subjectId: row.id,
      detail: { agentId, via: VIA },
    });
  }
  if (!digest || held.some((row) => row.digest === digest)) return;
  const id = newId("key");
  await tx.insert(apiKeys).values({ id, label: who.keyLabel, digestSha256: digest, createdBy: agentId, scope: "full" });
  await recordAdminEvent(tx, {
    actorUserId: null,
    action: "api_key.minted_for_agent",
    subjectId: id,
    detail: { agentId, label: who.keyLabel, scope: "full", expiresAt: null, via: VIA },
  });
}

/** A secret sealed under an earlier APP_SECRET no longer opens: that reads as changed, so the link rewrites it rather than fails. */
function holdsSecret(sealed: string, secret: string): boolean {
  try {
    return decryptSecret(sealed) === secret;
  } catch {
    return false;
  }
}

/** ponytail: every webhook this agent holds is the link's, because neither Fennec nor Library registers one through its key. */
export async function syncWebhook(tx: DbOrTx, agentId: string, want: { url: string; secret: string } | null, events: readonly string[] = EVENTS): Promise<void> {
  const [held] = await tx.select().from(webhooks).where(eq(webhooks.createdBy, agentId)).limit(1);
  const note = (action: string, subjectId: string) =>
    recordAdminEvent(tx, { actorUserId: null, action, subjectId, detail: { agentId, via: VIA } });
  if (!want) {
    if (!held) return;
    await tx.delete(webhooks).where(eq(webhooks.createdBy, agentId));
    await note("webhook.removed_for_agent", held.id);
  } else if (!held) {
    // Not `createWebhook`: its address check would make a DNS blip at boot fail the link. Delivery checks every attempt.
    const id = newId("wbh");
    await tx.insert(webhooks).values({ id, url: want.url, secret: encryptSecret(want.secret), events: [...events], createdBy: agentId });
    await note("webhook.registered_for_agent", id);
  } else {
    // A link made before an event was added gets it too; an event an admin added on Settings stays.
    const missing = events.filter((e) => !held.events.includes(e));
    const moved = held.url !== want.url || !holdsSecret(held.secret, want.secret);
    if (!moved && !missing.length) return;
    await tx.update(webhooks).set({ ...(moved ? { url: want.url, secret: encryptSecret(want.secret) } : {}),
      ...(missing.length ? { events: [...held.events, ...missing] } : {}) }).where(eq(webhooks.id, held.id));
    await note("webhook.changed_for_agent", held.id);
  }
}
