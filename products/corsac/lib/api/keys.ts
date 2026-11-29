import { newToken, sha256Hex } from "@codefox/shared/auth/tokens.ts";
import { createApiKeyStore } from "@codefox/shared/keys/api-keys.ts";
import { inArray } from "drizzle-orm";
import { recordAdminEvent } from "@/lib/auth/agents";
import type { DbOrTx } from "@/lib/db/client";
import { apiKeys, users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";

export type ApiKeyRow = typeof apiKeys.$inferSelect;

export type ApiKeyScope = "read" | "full";

/**
 * Mint / verify / revoke over the suite's one key store
 * (`@codefox/shared/keys/api-keys.ts`), which Corsac, Pampas and Fennec share.
 * What stays here is what is Corsac's: the `csk_` prefix, the bare-sha256
 * digest both this product's rows and Pampas' are stored under, the `read` /
 * `full` scope, and the three refusals below.
 */
const keys = createApiKeyStore({
  table: {
    table: apiKeys,
    digest: "digestSha256",
    expiresAt: "expiresAt",
  },
  newId: () => newId("key"),
  mintPrefix: "csk_",
  newSecret: newToken,
  digest: sha256Hex,
});

/**
 * Mint a `csk_` API key. The plaintext is returned ONCE — only its sha256
 * digest is stored, so it can never be shown again. `scope` defaults to `full`
 * (unrestricted, the historical behaviour); a `read` key is refused on any
 * mutating request. `expiresAt` null = never expires.
 */
export async function createApiKey(
  dbx: DbOrTx,
  args: { label: string; createdBy: string; scope?: ApiKeyScope; expiresAt?: Date | null },
): Promise<{ id: string; key: string }> {
  const { id, key } = await keys.mint(dbx, {
    label: args.label,
    createdBy: args.createdBy,
    scope: args.scope ?? "full",
    expiresAt: args.expiresAt ?? null,
  });
  return { id, key };
}

/** Why a key for an agent was not minted. The message is the caller's to show. */
export class AgentKeyError extends Error {}

/**
 * Mint a `csk_` key FOR AN AGENT (0033): the one key in Corsac minted by
 * somebody other than the creator it acts as. `createdBy` is the agent, so the
 * key reaches what the agent reaches (`lib/api/auth.ts`); the admin who minted
 * it is the actor on its `admin_events` row. The plaintext is returned once,
 * as every key's is, and it is revoked like any other on Settings → API keys.
 *
 * Refused unless `actorUserId` is an active admin and `agentId` an active
 * agent: a person's key stays one only they have seen (the rule Admin's
 * `createAgentSuiteKey` keeps for `cfs_` keys).
 */
export async function createAgentApiKey(
  dbx: DbOrTx,
  args: {
    actorUserId: string;
    agentId: string;
    label: string;
    scope?: ApiKeyScope;
    expiresAt?: Date | null;
  },
): Promise<{ id: string; key: string }> {
  return dbx.transaction(async (tx) => {
    const rows = await tx
      .select({ id: users.id, role: users.role, kind: users.kind, deactivatedAt: users.deactivatedAt })
      .from(users)
      .where(inArray(users.id, [args.actorUserId, args.agentId]));
    const actor = rows.find((r) => r.id === args.actorUserId);
    const agent = rows.find((r) => r.id === args.agentId);
    if (!actor || actor.role !== "admin" || actor.kind !== "person" || actor.deactivatedAt) {
      throw new AgentKeyError("Only a manager mints a key for an agent");
    }
    if (!agent || agent.kind !== "agent") {
      throw new AgentKeyError("A key is minted for an agent only: a person mints their own");
    }
    if (agent.deactivatedAt) throw new AgentKeyError("That agent is switched off; switch it back on first");
    const scope = args.scope ?? "full";
    const minted = await createApiKey(tx, {
      label: args.label,
      createdBy: agent.id,
      scope,
      expiresAt: args.expiresAt ?? null,
    });
    await recordAdminEvent(tx, {
      actorUserId: actor.id,
      action: "api_key.minted_for_agent",
      subjectId: minted.id,
      detail: { agentId: agent.id, label: args.label, scope, expiresAt: args.expiresAt?.toISOString() ?? null },
    });
    return minted;
  });
}

/** Why a bearer token was refused. The caller turns this into 401 wording. */
export type BearerFailure = "malformed" | "unknown" | "expired";

export type BearerResult = { ok: true; row: ApiKeyRow } | { ok: false; reason: BearerFailure };

/**
 * Digest lookup; bumps lastUsedAt on a hit. Refusals are distinguished so the
 * 401 can say which of the three happened — the three we can tell apart
 * without guessing. Environment (test vs live) is deliberately NOT among them:
 * `csk_` keys carry no environment marker and `apiKeys` has no column for one,
 * so a prefix convention would have to break every key already issued.
 */
export async function verifyBearer(dbx: DbOrTx, token: string): Promise<BearerResult> {
  const result = await keys.authenticate(dbx, token);
  if (result.ok) return { ok: true, row: result.row };
  // A revoked key reads exactly like a deleted one did before 0022: "unknown".
  return { ok: false, reason: result.reason === "revoked" ? "unknown" : result.reason };
}

/**
 * Revoke a key: it stops authenticating on the next request. A stamp, not a
 * delete (0022) — the row stays so who minted it and when it was last used
 * survive the revoke. Idempotent: the first revoke's instant is kept. Returns
 * false when no live key has that id.
 */
export async function revokeApiKey(dbx: DbOrTx, id: string): Promise<boolean> {
  return keys.revoke(dbx, id);
}
