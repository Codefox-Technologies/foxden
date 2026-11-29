import { and, desc, eq, isNull } from "drizzle-orm";
import { sha256Hex } from "@codefox/shared/auth/tokens.ts";
import {
  createOAuthService,
  type OAuthServiceDeps,
  type OAuthStore,
} from "@codefox/shared/mcp/oauth.ts";
import { drizzleOAuthStore } from "@codefox/shared/mcp/oauth-drizzle.ts";
import { newId } from "@/common/ids";
import type { Db, DbOrTx } from "@/db/client";
import { identities, mcpOauthClients, mcpOauthCodes } from "@/db/schema";
import { writeAudit } from "@/modules/audit/service";
import { noteAgentCredential, noteAssistantConnected } from "@/modules/notifications/writers";
import { createSuiteKey, McpKeyRefused } from "@/modules/mcp-keys/service";

/**
 * The OAuth 2.1 authorization server in front of the `foxden` gateway (`/api/suite/mcp`), the
 * suite's one MCP server.
 *
 * All of the grant (DCR, CIMD, PKCE, single-use codes) is the suite's shared core
 * (`@codefox/shared/mcp/oauth.ts`); this module is only what is Admin's: the tables
 * (`mcpOAuthStore`) and what a redeemed code turns into, a `cfs_` key minted by `createSuiteKey`
 * (`issueOAuthSuiteKey`), the same row on the console's MCP page with a Revoke button.
 */

/** The `OAuthStore` port over Admin's drizzle tables. */
export function mcpOAuthStore(
  db: DbOrTx,
  opts: {
    /** Stamp inserted clients as hand-made (the MCP page, migration 0022). */
    manual?: boolean;
  } = {},
): OAuthStore {
  return drizzleOAuthStore(db, {
    clients: mcpOauthClients,
    codes: mcpOauthCodes,
    secretHashColumn: "secretHash",
    userColumn: "identityId",
    manual: opts.manual ?? false,
    touchOnUpsert: "updatedAt",
  });
}

/** The service over a given db — the routes use {@link mcpOAuth}; tests pass their own deps. */
export function createMcpOAuth(db: DbOrTx, deps: Partial<OAuthServiceDeps> = {}) {
  return createOAuthService(mcpOAuthStore(db), { newId: () => newId("mca"), ...deps });
}

/** A client created on the MCP page, as the page lists it. */
export interface ManualOAuthClient {
  clientId: string;
  clientName: string;
  redirectUris: string[];
  confidential: boolean;
  createdAt: Date;
}

/**
 * Create a client by hand, for claude.ai's "Use your own OAuth client". The
 * shared grant validates the redirect URIs (the same rule as DCR) and issues
 * the secret; the row is stamped `manual` and audited in one transaction. The
 * secret's only trip anywhere is this return value — only its sha256 is kept.
 * Throws the shared `OAuthError("invalid_redirect_uri")` for a URI outside
 * the allowlist.
 */
export async function createManualOAuthClient(
  db: Db,
  input: {
    clientName: string;
    redirectUris: string[];
    confidential: boolean;
    actorIdentityId: string;
    /** Operator-trusted https origins (`MCP_TRUSTED_REDIRECT_ORIGINS`); confidential clients only. */
    trustedRedirectOrigins?: readonly string[];
  },
): Promise<{ clientId: string; clientName: string; clientSecret: string | null }> {
  return db.transaction(async (tx) => {
    const svc = createOAuthService(mcpOAuthStore(tx, { manual: true }), { newId: () => newId("mca") });
    const { client, clientSecret } = await svc.createManualClient({
      clientName: input.clientName,
      redirectUris: input.redirectUris,
      confidential: input.confidential,
      trustedRedirectOrigins: input.trustedRedirectOrigins,
    });
    await writeAudit(tx, {
      actorIdentityId: input.actorIdentityId,
      action: "mcp_oauth_client.created",
      entityType: "mcp_oauth_client",
      entityId: client.clientId,
      after: { name: client.clientName, redirectUris: client.redirectUris, confidential: input.confidential },
    });
    return { clientId: client.clientId, clientName: client.clientName, clientSecret };
  });
}

/** `MCP_TRUSTED_REDIRECT_ORIGINS` as a list of origins; unset is none. */
export function trustedRedirectOrigins(raw: string | undefined): string[] {
  return (raw ?? "")
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean);
}

/** Every hand-made client, newest first. DCR/CIMD rows are not this list's. */
export async function listManualOAuthClients(db: DbOrTx): Promise<ManualOAuthClient[]> {
  const rows = await db
    .select({
      clientId: mcpOauthClients.clientId,
      clientName: mcpOauthClients.clientName,
      redirectUris: mcpOauthClients.redirectUris,
      secretHash: mcpOauthClients.secretHash,
      createdAt: mcpOauthClients.createdAt,
    })
    .from(mcpOauthClients)
    .where(and(eq(mcpOauthClients.manual, true), isNull(mcpOauthClients.agentIdentityId)))
    .orderBy(desc(mcpOauthClients.createdAt));
  return rows.map(({ secretHash, ...row }) => ({ ...row, confidential: secretHash !== null }));
}

/**
 * Delete a hand-made client. Its pending codes go with it (FK cascade), so no
 * connection in flight can finish; keys it already minted are ordinary `cfs_`
 * keys and stay valid until revoked on this page. Only `manual` rows:
 * the DCR/CIMD rows claude.ai registers itself are not the page's to remove.
 * Returns false when there was no such hand-made client.
 */
export async function deleteManualOAuthClient(
  db: Db,
  input: { clientId: string; actorIdentityId: string },
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .delete(mcpOauthClients)
      .where(
        and(
          eq(mcpOauthClients.clientId, input.clientId),
          eq(mcpOauthClients.manual, true),
          isNull(mcpOauthClients.agentIdentityId),
        ),
      )
      .returning({ clientName: mcpOauthClients.clientName });
    if (!row) return false;
    await writeAudit(tx, {
      actorIdentityId: input.actorIdentityId,
      action: "mcp_oauth_client.deleted",
      entityType: "mcp_oauth_client",
      entityId: input.clientId,
      before: { name: row.clientName },
    });
    return true;
  });
}

/** `mcp_api_keys.label` is at most 64 characters (a CHECK constraint). */
const MAX_LABEL = 64;

export function oauthKeyLabel(clientName: string): string {
  const label = `OAuth · ${clientName.trim() || "MCP client"}`;
  return label.length > MAX_LABEL ? `${label.slice(0, MAX_LABEL - 1)}…` : label;
}

/** The path of the `codefox` suite gateway on this origin. */
export const SUITE_MCP_PATH = "/api/suite/mcp";

/**
 * What a code from this authorization server becomes: a `codefox` gateway `cfs_` key. Until
 * a code could also become a console `cfa_` key for this console's own `/api/mcp`;
 * that door is closed (product owner: one MCP for the suite, the gateway), and the console's
 * tools are reached through the gateway as `admin_*`. The type stays a name so the token
 * endpoint and the consent screen read as before.
 */
export type ConsentScope = "suite";

/**
 * Every consent is for the gateway, whatever `scope` or `resource` the client sent: a client that
 * still asks for the console's old resource gets the one server there is.
 */
export function resolveConsentScope(_p: { scope?: string | null; resource?: string | null }): ConsentScope {
  return "suite";
}

/**
 * The scope an auth code was issued with, read by the code itself. The shared
 * core's `consumeAuthCode` returns only the user, so the token endpoint reads
 * the row it just burned (by the same sha256 the core stored) to learn which
 * resource the person consented to. `null` = no such code.
 */
export async function codeScope(db: DbOrTx, code: string): Promise<ConsentScope | null> {
  const row = (
    await db
      .select({ scope: mcpOauthCodes.scope })
      .from(mcpOauthCodes)
      .where(eq(mcpOauthCodes.codeHash, sha256Hex(code)))
      .limit(1)
  )[0];
  return row ? "suite" : null;
}

/**
 * Mint the access token for a redeemed `suite` code: a `cfs_` key for that
 * identity, labelled after the client. Throws `McpKeyRefused("no_app_access")`
 * when the person lost every grant (or was suspended) between consent and
 * exchange.
 */
export async function issueOAuthSuiteKey(
  db: Db,
  input: { identityId: string; clientName: string },
): Promise<string> {
  const { token } = await createSuiteKey(db, {
    identityId: input.identityId,
    label: oauthKeyLabel(input.clientName),
    actorIdentityId: input.identityId,
  });
  // The console's bell: a new assistant acting as somebody is worth an owner's glance (never fails the exchange).
  await noteAssistantConnected(db, { identityId: input.identityId });
  return token;
}

/** A machine client as an agent's People record lists it. Never the secret. */
export interface AgentOAuthClient {
  clientId: string;
  clientName: string;
  createdAt: Date;
}

/**
 * Make a machine client for an agent: confidential, no redirect URI, the
 * secret returned ONCE (only its sha256 is kept). The identity must be an
 * agent (`not_an_agent` otherwise): a person is never given a client that can
 * sign in unattended, and the token endpoint checks the same again at
 * exchange. Audited with the actor who made it.
 */
export async function createAgentOAuthClient(
  db: Db,
  input: { identityId: string; actorIdentityId: string },
): Promise<{ clientId: string; clientName: string; clientSecret: string }> {
  const made = await db.transaction(async (tx) => {
    const [target] = await tx
      .select({ kind: identities.kind, name: identities.name, email: identities.email })
      .from(identities)
      .where(eq(identities.id, input.identityId))
      .limit(1);
    if (target?.kind !== "agent") {
      throw new McpKeyRefused(
        "not_an_agent",
        "a client_credentials client can be made only for an agent; a person signs in.",
      );
    }
    const svc = createOAuthService(mcpOAuthStore(tx, { manual: true }), { newId: () => newId("mca") });
    const clientName = (target.name || target.email).slice(0, 120);
    const { client, clientSecret } = await svc.createMachineClient({ clientName });
    await tx
      .update(mcpOauthClients)
      .set({ agentIdentityId: input.identityId })
      .where(eq(mcpOauthClients.clientId, client.clientId));
    await writeAudit(tx, {
      actorIdentityId: input.actorIdentityId,
      action: "mcp_oauth_client.agent_created",
      entityType: "mcp_oauth_client",
      entityId: client.clientId,
      after: { agentIdentityId: input.identityId, name: client.clientName },
    });
    return { clientId: client.clientId, clientName: client.clientName, clientSecret };
  });
  // After the commit, so the bell never rolls the client back; never the secret.
  await noteAgentCredential(db, { agentId: input.identityId, actorId: input.actorIdentityId, what: "client" });
  return made;
}

/** An agent's machine clients, newest first. */
export async function listAgentOAuthClients(db: DbOrTx, identityId: string): Promise<AgentOAuthClient[]> {
  return db
    .select({
      clientId: mcpOauthClients.clientId,
      clientName: mcpOauthClients.clientName,
      createdAt: mcpOauthClients.createdAt,
    })
    .from(mcpOauthClients)
    .where(eq(mcpOauthClients.agentIdentityId, identityId))
    .orderBy(desc(mcpOauthClients.createdAt));
}

/** Remove an agent's machine client; its secret stops working at once. False when there was none. */
export async function deleteAgentOAuthClient(
  db: Db,
  input: { clientId: string; identityId: string; actorIdentityId: string },
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .delete(mcpOauthClients)
      .where(
        and(
          eq(mcpOauthClients.clientId, input.clientId),
          eq(mcpOauthClients.agentIdentityId, input.identityId),
        ),
      )
      .returning({ clientName: mcpOauthClients.clientName });
    if (!row) return false;
    await writeAudit(tx, {
      actorIdentityId: input.actorIdentityId,
      action: "mcp_oauth_client.agent_deleted",
      entityType: "mcp_oauth_client",
      entityId: input.clientId,
      before: { agentIdentityId: input.identityId, name: row.clientName },
    });
    return true;
  });
}

/**
 * The agent a machine client stands for, or null for every other client (DCR,
 * CIMD, hand-made): those have no agent, so the grant is refused for them.
 */
export async function agentOfClient(db: DbOrTx, clientId: string): Promise<string | null> {
  const [row] = await db
    .select({ agentIdentityId: mcpOauthClients.agentIdentityId })
    .from(mcpOauthClients)
    .where(eq(mcpOauthClients.clientId, clientId))
    .limit(1);
  return row?.agentIdentityId ?? null;
}
