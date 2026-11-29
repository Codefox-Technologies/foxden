import { and, eq, isNull } from "drizzle-orm";
import type { Role } from "@codefox/shared/access";
import { logAccessDecision } from "@codefox/shared/auth/grants.ts";
import { rateLimitInfo, type RateLimitInfo } from "@codefox/shared/http/rate-limit.ts";
import { readMcpCredential } from "@codefox/shared/mcp/credential.ts";
import { createSuiteAuth, looksLikeSuiteToken, SUITE_GATEWAY_KEY_REF as GATEWAY_KEY_REF, type SuiteTokenVerifier } from "@codefox/shared/mcp/suite-token.ts";
import { decideAccess } from "@/lib/access/feed";
import { GATEWAY_CLIENT, sessionForCall, type Credential } from "@/lib/ai-sessions/register";
import { env, togetherSettings, type Env } from "@/lib/config/env";
import { getDb, type DbOrTx } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { LIBRARY_APP_ID } from "@/lib/suite/app";

/**
 * Who a call to /api/mcp is (§12). the endpoint is the `foxden` gateway's backend and nothing
 * else: the one credential is the gateway's per-call token (`@codefox/shared/mcp/suite-token.ts`), read by the
 * suite's `readMcpCredential` (`Authorization: Bearer`, then `x-api-key`, then `x-auth-token`), accepted only
 * while `CODEFOX_AUTH_ISSUER` is set, and resolved strictly by `app_user_id`, never by email. A person's own Claude
 * reads what they read and writes where they may, never more; an agent identity (`users.kind = 'agent'`) arrives
 * the same way and gets exactly its own rights. With no issuer every call is refused.
 *
 * The user must be active in Library, and Foxden Admin's access decision applies as it does to a session
 * (`enforce` refuses a revoked grant). Every refusal is the same 401; the reason is logged, never answered (the
 * raw `createSuiteAuth`, not `createSuiteUserAuth`, so the reason is Library's to log).
 */

export interface McpUser {
  id: string;
  organisationId: string;
  role: Role;
  kind: "person" | "agent";
  name: string;
}

export interface McpCtx {
  user: McpUser;
  /** The audit rail's `keyRef`: `codefox_gateway`, the suite token's. */
  keyRef: string;
  /**
   * The AI session the call belongs to (§6.4: an AI session reverts as one; lib/ai-sessions/register.ts):
   * the `mcs_` id /api/mcp named at `initialize` when the same credential sends it back, else the
   * credential's current `ais_` run of writes (the gateway carries no session). A write that names its
   * session (`session_id`, lib/mcp/session.ts) runs in that one instead.
   */
  sessionId: string;
  /** What an AI session records of where the call came from (`Credential.client`); unset in tests. */
  client?: string;
}

/** The audit rail's `keyRef` for a call through the `foxden` gateway (one constant: it names the gateway on this box). */
export const SUITE_GATEWAY_KEY_REF = GATEWAY_KEY_REF;

/** The header a client sends back once `initialize` named its session (Streamable HTTP). */
export const SESSION_HEADER = "mcp-session-id";
const suite = createSuiteAuth({ appId: LIBRARY_APP_ID, issuer: () => env().CODEFOX_AUTH_ISSUER });

/** The process's suite-token verifier (the shared kit's cache: its JWKS and replay set), or null with no issuer. */
export function suiteTokenVerifier(e: Pick<Env, "CODEFOX_AUTH_ISSUER"> = env()): SuiteTokenVerifier | null {
  return suite.verifier(e.CODEFOX_AUTH_ISSUER ?? null);
}

async function activeUser(dbx: DbOrTx, id: string, organisationId?: string): Promise<McpUser | null> {
  const [row] = await dbx
    .select({ id: users.id, organisationId: users.organisationId, role: users.role, kind: users.kind, name: users.name })
    .from(users)
    .where(and(eq(users.id, id), isNull(users.deactivatedAt), organisationId ? eq(users.organisationId, organisationId) : undefined))
    .limit(1);
  if (!row || !logAccessDecision(row.id, await decideAccess(row.id))) return null;
  return row;
}

/** `client`: what an AI session records of where the call came from (the gateway). */
export type CredentialResult = { ok: true; user: McpUser; keyRef: string; client: string } | { ok: false; reason: string };

/** The user a credential is, or why not. */
export async function resolveCredential(
  credential: string | null,
  opts: { dbx?: DbOrTx; verify?: SuiteTokenVerifier | null } = {},
): Promise<CredentialResult> {
  const dbx = opts.dbx ?? getDb();
  if (!credential) return { ok: false, reason: "no credential" };
  if (!looksLikeSuiteToken(credential)) return { ok: false, reason: "not a suite token" };
  const result = await suite.authenticate(credential, opts.verify === undefined ? suiteTokenVerifier() : opts.verify);
  if (!result.ok) {
    return { ok: false, reason: result.code === "no_issuer" ? "suite token without CODEFOX_AUTH_ISSUER" : `suite token ${result.code}` };
  }
  const user = await activeUser(dbx, result.appUserId);
  // The gateway narrows a connection to reads itself (`?readonly=true`); its token is the person's whole authority.
  return user ? { ok: true, user, keyRef: SUITE_GATEWAY_KEY_REF, client: GATEWAY_CLIENT } : { ok: false, reason: "suite token names no active user" };
}

const unauthorized = () =>
  Response.json(
    { error: "invalid_token", error_description: "Vulpes Library's MCP server is reached through the codefox server in Foxden Admin." },
    { status: 401, headers: { "www-authenticate": "Bearer", "cache-control": "no-store" } },
  );

/**
 * Calls per person through the gateway, Corsac's and Pampas' budget (its one key ref speaks for everyone, so one
 * person must not spend another's).
 */
export const MCP_LIMIT = { max: 120, windowMs: 60_000 };

const limitHeaders = (info: RateLimitInfo): Record<string, string> => ({
  "ratelimit-limit": String(info.limit),
  "ratelimit-remaining": String(info.remaining),
  "ratelimit-reset": String(info.resetSeconds),
});

/**
 * /api/mcp's authentication: the call's context, the credential (for `initialize` to record the session it
 * names) and the rate-limit headers its answer carries, or the 401 (the transport adds the discovery
 * challenge) or 429 to send.
 */
export async function authenticateMcp(req: Request): Promise<{ ctx: McpCtx; credential: Credential; headers: Record<string, string> } | Response> {
  const result = await resolveCredential(readMcpCredential((name) => req.headers.get(name)));
  if (!result.ok) {
    console.warn(`[mcp] refused: ${result.reason}`);
    return unauthorized();
  }
  const info = rateLimitInfo("mcp", `${result.keyRef}:${result.user.id}`, MCP_LIMIT);
  if (!info.ok) {
    return Response.json(
      { error: "rate_limited", error_description: `At most ${MCP_LIMIT.max} calls a minute for one person. Wait ${info.resetSeconds}s for the whole budget, or a second for the next call.` },
      { status: 429, headers: { ...limitHeaders(info), "retry-after": String(info.resetSeconds), "cache-control": "no-store" } },
    );
  }
  const credential: Credential = { organisationId: result.user.organisationId, userId: result.user.id, keyRef: result.keyRef, client: result.client };
  const sessionId = await sessionForCall(getDb(), credential, req.headers.get(SESSION_HEADER)?.trim() || null, togetherSettings().aiSessionIdleMs);
  return { ctx: { user: result.user, keyRef: result.keyRef, sessionId, client: result.client }, credential, headers: limitHeaders(info) };
}
