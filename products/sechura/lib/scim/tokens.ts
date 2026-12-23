import { and, eq, isNull, lt, or, sql } from "drizzle-orm";
import { newToken, sha256Hex } from "@codefox/shared/auth/tokens.ts";
import { createApiKeyStore } from "@codefox/shared/keys/api-keys.ts";
import { actorFromPrincipal, loadSystemPrincipal, type Actor } from "@/lib/access/actor";
import { requireUiApproval } from "@/lib/access/capabilities";
import { DomainError, notFound } from "@/lib/core/errors";
import type { Id } from "@/lib/core/types";
import { scimToken } from "@/lib/db/schema/scim-token";
import { rows, toDate, type Tx } from "@/lib/db/tx";
import { newId } from "@/lib/ids";
import { recordScimEvent } from "./audit";
import { scimDark, SCIM_DARK_DETAIL } from "./dark";

/**
 * Minted by an admin in the app with a recent sign-in; only sha256 is stored. A token is the workspace's,
 * not its minter's, and acts as the System principal on `scim`, whose one capability is directory.sync.
 * `swscim_` keeps it apart from an API key (`swk_`): each is refused at the other's door.
 */
export const SCIM_TOKEN_SHAPE = /^swscim_[0-9A-Za-z]{32}$/;

const store = createApiKeyStore({
  table: { table: scimToken, digest: "digestSha256", prefix: "prefix" },
  newId,
  mintPrefix: "swscim_",
  newSecret: newToken,
  digest: sha256Hex,
  shape: SCIM_TOKEN_SHAPE,
});

export interface ScimTokenView {
  id: Id; workspaceId: Id; label: string; prefix: string;
  createdBy: string; createdAt: Date; lastUsedAt: Date | null; revokedAt: Date | null;
}

const isUiAdmin = (a: Actor) => a.channel === "ui" && a.principal.kind === "member" && a.principal.role === "admin" && !a.principal.deactivatedAt;

/** The plaintext is returned once and never stored. Refused while SCIM is dark. */
export async function mintScimToken(tx: Tx, actor: Actor, input: { label: string }): Promise<{ id: Id; token: string }> {
  requireUiApproval(actor);
  if (scimDark()) throw new DomainError("validation", SCIM_DARK_DETAIL);
  const label = input.label.trim();
  if (!label || label.length > 100) throw new DomainError("validation", "A token needs a label of 1 to 100 characters.");
  const minted = await store.mint(tx, { workspaceId: actor.principal.workspaceId, label, createdBy: actor.principal.id });
  await recordScimEvent(tx, {
    workspaceId: actor.principal.workspaceId, channel: "ui", actorId: actor.principal.id,
    action: "token.mint", outcome: "ok", targetType: "token", targetId: minted.id,
  });
  return { id: minted.id, token: minted.key };
}

/** Effective on its very next call. The row stays. Revoking twice is a no-op. */
export async function revokeScimToken(tx: Tx, actor: Actor, id: Id): Promise<void> {
  requireUiApproval(actor);
  const [row] = await tx.select({ id: scimToken.id }).from(scimToken)
    .where(and(eq(scimToken.id, id), eq(scimToken.workspaceId, actor.principal.workspaceId))).limit(1);
  if (!row) throw notFound("token");
  const done = await rows(tx, sql`
    UPDATE scim_token SET revoked_at = now(), revoked_by = ${actor.principal.id}
    WHERE id = ${id} AND revoked_at IS NULL RETURNING id`);
  if (!done.length) return;
  await recordScimEvent(tx, {
    workspaceId: actor.principal.workspaceId, channel: "ui", actorId: actor.principal.id,
    action: "token.revoke", outcome: "ok", targetType: "token", targetId: id,
  });
}

/** Newest first, never their digest. Admins, from the app. */
export async function listScimTokens(tx: Tx, actor: Actor): Promise<ScimTokenView[]> {
  if (!isUiAdmin(actor)) throw new DomainError("forbidden", "Only a manager can manage SCIM, from the app.");
  const r = await rows<Record<string, unknown>>(tx, sql`
    SELECT t.id, t.workspace_id, t.label, t.prefix, p.name AS created_by, t.created_at, t.last_used_at, t.revoked_at
    FROM scim_token t JOIN principal p ON p.id = t.created_by
    WHERE t.workspace_id = ${actor.principal.workspaceId}
    ORDER BY t.created_at DESC, t.id DESC`);
  return r.map((x) => ({
    id: x.id as Id, workspaceId: x.workspace_id as Id, label: x.label as string, prefix: x.prefix as string,
    createdBy: x.created_by as string, createdAt: toDate(x.created_at)!, lastUsedAt: toDate(x.last_used_at), revokedAt: toDate(x.revoked_at),
  }));
}

export type ScimTokenRefusal =
  | { ok: false; reason: "malformed" | "unknown" }
  | { ok: false; reason: "revoked"; tokenId: Id; workspaceId: Id };

/** Read-only: the gate stamps `last_used_at` (touchScimToken). */
export interface LiveScimToken { id: Id; workspaceId: Id; label: string }

export async function authenticateScimToken(tx: Tx, token: string): Promise<{ ok: true; token: LiveScimToken } | ScimTokenRefusal> {
  if (!SCIM_TOKEN_SHAPE.test(token)) return { ok: false, reason: "malformed" };
  const [row] = await tx.select().from(scimToken).where(eq(scimToken.digestSha256, store.digest(token))).limit(1);
  if (!row) return { ok: false, reason: "unknown" };
  if (row.revokedAt) return { ok: false, reason: "revoked", tokenId: row.id, workspaceId: row.workspaceId };
  return { ok: true, token: { id: row.id, workspaceId: row.workspaceId, label: row.label } };
}

/** `last_used_at`, at most once a minute per token (as touchApiKey). */
export async function touchScimToken(tx: Tx, id: Id): Promise<void> {
  await tx.update(scimToken).set({ lastUsedAt: new Date() }).where(and(
    eq(scimToken.id, id),
    or(isNull(scimToken.lastUsedAt), lt(scimToken.lastUsedAt, new Date(Date.now() - 60_000))),
  ));
}

export async function scimActor(tx: Tx, token: Pick<LiveScimToken, "id" | "workspaceId">): Promise<Actor> {
  const system = await loadSystemPrincipal(tx, token.workspaceId);
  return actorFromPrincipal(system, [], { channel: "scim", credentialId: token.id });
}
