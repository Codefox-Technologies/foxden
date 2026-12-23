import { keyCreatorRefusal, type CreatorRefusal } from "@codefox/shared/keys/creator-gate.ts";
import { admittedByFeed, decideAccess, guestConflict } from "@/lib/access/feed";
import { and, eq, isNull, lt, or, sql } from "drizzle-orm";
import { newToken, sha256Hex } from "@codefox/shared/auth/tokens.ts";
import { createApiKeyStore } from "@codefox/shared/keys/api-keys.ts";
import { isSystem, loadActor, loadPrincipal, type Actor, type CredentialScope } from "@/lib/access/actor";
import { capabilitiesOf, isMachineChannel } from "@/lib/access/capabilities";
import { DomainError, notFound } from "@/lib/core/errors";
import type { Id } from "@/lib/core/types";
import { apiKey, type ApiKeyRow } from "@/lib/db/schema/api-key";
import { one, type Tx } from "@/lib/db/tx";
import { newId } from "@/lib/ids";
import { recordSecurityEvent } from "@/lib/audit/security";

/**
 * Machine credentials. A key is `swk_` + 32 characters; only its sha256 is stored. Each names ONE
 * principal and ONE channel, fixed at mint: the channel is never taken from what a request says.
 * Minting, revoking and the self-apply switch are only reachable from the `ui` channel (or the System
 * actor, for the operator script). No REST route or MCP tool calls them.
 */
export const KEY_SHAPE = /^swk_[A-Za-z0-9]{32}$/;

const store = createApiKeyStore({
  table: { table: apiKey, digest: "digestSha256", prefix: "prefix" },
  newId,
  mintPrefix: "swk_",
  newSecret: newToken,
  digest: sha256Hex,
  shape: KEY_SHAPE,
});

export type KeyRefusal = "malformed" | "unknown" | "revoked" | "inactive";

export interface ApiKeyView {
  id: Id; principalId: Id; channel: ApiKeyRow["channel"]; label: string; prefix: string;
  scope: CredentialScope;
  createdAt: Date; lastUsedAt: Date | null; revokedAt: Date | null;
}

const view = (r: ApiKeyRow): ApiKeyView => ({
  id: r.id, principalId: r.principalId, channel: r.channel, label: r.label, prefix: r.prefix,
  scope: r.scope,
  createdAt: r.createdAt, lastUsedAt: r.lastUsedAt, revokedAt: r.revokedAt,
});

function requireUiOrSystem(actor: Actor): void {
  if (isSystem(actor)) return;
  if (isMachineChannel(actor.channel) || actor.channel !== "ui")
    throw new DomainError("forbidden", "API keys can only be managed from the app.");
  if (!actor.recentAuth) throw new DomainError("reauth_required", "Please sign in again to confirm.");
}

/**
 * A person mints only their own; an agent's credential needs an admin. The plaintext is returned once and
 * never stored.
 */
export async function mintApiKey(
  tx: Tx,
  actor: Actor,
  input: { label: string; scope?: CredentialScope; principalId?: Id },
): Promise<{ id: Id; key: string; channel: ApiKeyRow["channel"] }> {
  requireUiOrSystem(actor);
  const label = input.label.trim();
  if (!label || label.length > 100) throw new DomainError("validation", "A key needs a label of 1–100 characters.");
  const holderId = input.principalId ?? actor.principal.id;
  const holder = await loadPrincipal(tx, holderId).catch(() => null);
  if (!holder || holder.workspaceId !== actor.principal.workspaceId) throw notFound("person");
  if (holder.deactivatedAt) throw new DomainError("validation", "That person or agent is deactivated.");
  if (holder.kind === "client" || holder.kind === "automation")
    throw new DomainError("validation", "Only members, guests and agents can hold API keys.");
  if (!isSystem(actor) && holder.id !== actor.principal.id) {
    if (holder.kind !== "agent") throw new DomainError("forbidden", "You can only create keys for yourself or for an agent.");
    if (!capabilitiesOf(actor).has("members.manage")) throw new DomainError("forbidden", "Only a manager can create an agent's credential.");
  }
  const channel = holder.kind === "agent" ? "agent" : "api_key";
  const minted = await store.mint(tx, {
    workspaceId: holder.workspaceId, principalId: holder.id, channel, label,
    scope: input.scope ?? "readwrite", createdBy: actor.principal.id,
  });
  await recordSecurityEvent(tx, { kind: "api_key.created", actor, subjectId: holder.id, subjectRef: minted.id, detail: { label, scope: input.scope ?? "readwrite", channel } });
  return { id: minted.id, key: minted.key, channel };
}

export async function revokeApiKey(tx: Tx, actor: Actor, keyId: Id): Promise<void> {
  requireUiOrSystem(actor);
  const row = await keyRow(tx, actor, keyId);
  if (!isSystem(actor) && row.principalId !== actor.principal.id && !capabilitiesOf(actor).has("members.manage"))
    throw notFound("key");
  await store.revoke(tx, row.id);
  if (!row.revokedAt) await recordSecurityEvent(tx, { kind: "api_key.revoked", actor, subjectId: row.principalId, subjectRef: row.id, detail: { label: row.label } });
}

/** The actor's own keys; an admin sees the workspace's. Never the digest. */
export async function listApiKeys(tx: Tx, actor: Actor): Promise<ApiKeyView[]> {
  requireUiOrSystem(actor);
  const all = isSystem(actor) || capabilitiesOf(actor).has("members.manage");
  const rows = await store.list<ApiKeyRow>(tx, {
    where: all ? eq(apiKey.workspaceId, actor.principal.workspaceId)
      : and(eq(apiKey.workspaceId, actor.principal.workspaceId), eq(apiKey.principalId, actor.principal.id)),
  });
  return rows.map(view);
}

async function keyRow(tx: Tx, actor: Actor, keyId: Id): Promise<ApiKeyRow> {
  const [row] = await tx.select().from(apiKey)
    .where(and(eq(apiKey.id, keyId), eq(apiKey.workspaceId, actor.principal.workspaceId))).limit(1);
  if (!row) throw notFound("key");
  return row;
}

/**
 * Nothing is cached, so a revoked key or a deactivated holder is refused on the very next call. Read-only:
 * the gate rate-limits before anything writes, then stamps `last_used_at` through `touchApiKey`. The
 * shared store's `authenticate` writes on every accepted call, so it isn't used here.
 */
export async function actorFromApiKey(tx: Tx, token: string): Promise<{ ok: true; actor: Actor; key: ApiKeyView } | { ok: false; reason: KeyRefusal; creatorRefusal?: CreatorRefusal }> {
  if (!KEY_SHAPE.test(token)) return { ok: false, reason: "malformed" };
  const [row] = await tx.select().from(apiKey).where(eq(apiKey.digestSha256, store.digest(token))).limit(1);
  if (!row) return { ok: false, reason: "unknown" };
  if (row.revokedAt || row.channel === "oauth") return { ok: false, reason: "revoked" };
  const actor = await loadActor(tx, row.principalId, {
    channel: row.channel, recentAuth: false, credentialId: row.id, scope: row.scope,
  });
  const p = actor.principal;
  const creator = row.createdBy === p.id ? p : await one<{ kind: string; deactivatedAt: Date | null }>(tx, sql`
    SELECT kind, deactivated_at AS "deactivatedAt" FROM principal
    WHERE id = ${row.createdBy} AND workspace_id = ${row.workspaceId}`);
  // The local System principal mints operator keys and cannot hold an Admin
  // grant. The person or agent holding such a key still needs their own grant.
  const refusal = await keyCreatorRefusal(row.createdBy, {
    findCreator: async () => creator,
    isSwitchedOff: (c) => !!c.deactivatedAt,
    decideAccess,
  }, { skipFeed: creator?.kind === "automation" });
  if (refusal) return { ok: false, reason: "inactive", creatorRefusal: refusal };
  if (creator?.kind !== "automation" && await guestConflict(row.createdBy, creator?.kind))
    return { ok: false, reason: "inactive", creatorRefusal: "creator_off" };
  if (p.id !== row.createdBy && !(await admittedByFeed(p.id, p.kind))) return { ok: false, reason: "inactive" };
  if (p.deactivatedAt || p.workspaceId !== row.workspaceId || p.kind === "client" || p.kind === "automation")
    return { ok: false, reason: "inactive" };
  return { ok: true, actor, key: view(row) };
}

/** `last_used_at`, at most once a minute per key: a busy key is not one row write (and one row lock) per call. */
export const TOUCH_EVERY_MS = 60_000;
export async function touchApiKey(tx: Tx, keyId: Id): Promise<void> {
  await tx.update(apiKey).set({ lastUsedAt: new Date() }).where(and(
    eq(apiKey.id, keyId),
    or(isNull(apiKey.lastUsedAt), lt(apiKey.lastUsedAt, new Date(Date.now() - TOUCH_EVERY_MS))),
  ));
}
