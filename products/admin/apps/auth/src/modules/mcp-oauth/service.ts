import { and, desc, eq } from "drizzle-orm";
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
 * The grant itself is the suite's shared core (`@codefox/shared/mcp/oauth.ts`); here are the tables and the
 * `cfs_` key a redeemed code turns into.
 */

function mcpOAuthStore(
  db: DbOrTx,
  opts: {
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

export function createMcpOAuth(db: DbOrTx, deps: Partial<OAuthServiceDeps> = {}) {
  return createOAuthService(mcpOAuthStore(db), { newId: () => newId("mca"), ...deps });
}

export function trustedRedirectOrigins(raw: string | undefined): string[] {
  return (raw ?? "")
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean);
}

/** A CHECK on `mcp_api_keys.label`. */
const MAX_LABEL = 64;

export function oauthKeyLabel(clientName: string): string {
  const label = `OAuth · ${clientName.trim() || "MCP client"}`;
  return label.length > MAX_LABEL ? `${label.slice(0, MAX_LABEL - 1)}…` : label;
}

export const SUITE_MCP_PATH = "/api/suite/mcp";

/** A name, so the token endpoint and the consent screen keep one vocabulary. */
type ConsentScope = "suite";

/** Every consent is for the gateway, whatever `scope` or `resource` the client sent. */
export function resolveConsentScope(_p: { scope?: string | null; resource?: string | null }): ConsentScope {
  return "suite";
}

/**
 * Read from the row the token endpoint just burned, by the same sha256, because the shared core's
 * `consumeAuthCode` returns only the user. `null`: no such code.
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
 * Throws `McpKeyRefused("no_app_access")` when the person lost every grant or was suspended between consent
 * and exchange.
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
  // Never fails the exchange.
  await noteAssistantConnected(db, { identityId: input.identityId });
  return token;
}

/** Never the secret. */
interface AgentOAuthClient {
  clientId: string;
  clientName: string;
  createdAt: Date;
}

/**
 * Confidential, no redirect URI, the secret returned ONCE (only its sha256 is kept). Refuses anybody but an
 * agent: a person is never given a client that signs in unattended, and the token endpoint checks again at
 * exchange.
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

/** Its secret stops working at once. False when there was none. */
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

/** Null for every client with no agent (DCR, CIMD, hand-made), so the grant is refused for them. */
export async function agentOfClient(db: DbOrTx, clientId: string): Promise<string | null> {
  const [row] = await db
    .select({ agentIdentityId: mcpOauthClients.agentIdentityId })
    .from(mcpOauthClients)
    .where(eq(mcpOauthClients.clientId, clientId))
    .limit(1);
  return row?.agentIdentityId ?? null;
}
