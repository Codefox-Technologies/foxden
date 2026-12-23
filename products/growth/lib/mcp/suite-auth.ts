import { eq } from "drizzle-orm";
import { logAccessDecision } from "@codefox/shared/auth/grants.ts";
import { problem } from "@codefox/shared/http/problems.ts";
import { rateLimitInfo, type RateLimitInfo } from "@codefox/shared/http/rate-limit.ts";
import { readMcpCredential } from "@codefox/shared/mcp/credential.ts";
import { createSuiteUserAuth, SUITE_GATEWAY_KEY_REF, type SuiteTokenVerifier } from "@codefox/shared/mcp/suite-token.ts";
import { decideAccess } from "@/lib/access/feed";
import type { User } from "@/lib/auth/session";
import { HEAD } from "@/lib/brand/head";
import { env, type Env } from "@/lib/config/env";
import { getDb, type DbOrTx } from "@/lib/db/client";
import { users } from "@/lib/db/schema";

/**
 * The one credential is the gateway's per-call suite token, accepted only while `CODEFOX_AUTH_ISSUER` is set, and
 * resolved strictly by `app_user_id`, never by email. The person acts with exactly their level here: each tool checks
 * it itself. Foxden Admin's access decision applies as it does to a session. Every refusal is the same 401; the
 * reason is logged, never answered.
 */

export interface McpCtx {
  user: User;
  /** The suite token's, so a console `key.disable` on it parks the gateway on this box alone. */
  keyRef: string;
  /**
   * Kept only for the call's own reads of other products: Foxden Admin's minter asks for it as proof the person is
   * behind this call. Never stored.
   */
  callToken?: string;
}

const suite = createSuiteUserAuth<User, McpCtx, DbOrTx | undefined>({
  appId: "growth",
  issuer: () => env().CODEFOX_AUTH_ISSUER,
  onRefuse: (code) => console.warn(`[mcp] suite token refused: ${code}`),
  findActiveUser: async (userId, dbx) => {
    const [user] = await (dbx ?? getDb()).select().from(users).where(eq(users.id, userId)).limit(1);
    if (!user || !logAccessDecision(user.id, await decideAccess(user.id))) return null;
    return user;
  },
  toActor: (user) => ({ user, keyRef: SUITE_GATEWAY_KEY_REF }),
});

/** The process's verifier (the shared kit's cache: its JWKS and replay set), or null with no issuer. */
export function suiteTokenVerifier(e: Pick<Env, "CODEFOX_AUTH_ISSUER"> = env()): SuiteTokenVerifier | null {
  return suite.verifier(e.CODEFOX_AUTH_ISSUER ?? null);
}

/** The person a gateway token acts as, or null on every refusal. */
export async function resolveSuiteToken(token: string, verify: SuiteTokenVerifier | null = suiteTokenVerifier(), dbx?: DbOrTx): Promise<McpCtx | null> {
  return suite.resolve(token, verify, dbx);
}

/** Per person: the gateway's one key ref speaks for everyone, so one person never spends another's. */
export const MCP_LIMIT = { max: 120, windowMs: 60_000 };

const limitHeaders = (info: RateLimitInfo): Record<string, string> => ({
  "ratelimit-limit": String(info.limit),
  "ratelimit-remaining": String(info.remaining),
  "ratelimit-reset": String(info.resetSeconds),
});

export async function authenticateMcp(req: Request): Promise<{ ctx: McpCtx; headers: Record<string, string> } | Response> {
  const credential = readMcpCredential((name) => req.headers.get(name));
  const resolved = credential && suite.looksLikeSuiteToken(credential) ? await resolveSuiteToken(credential) : null;
  const ctx = resolved && credential ? { ...resolved, callToken: credential } : null;
  if (!ctx) {
    return problem(401, "Unauthorized", `${HEAD.name}'s tools are reached only through the foxden gateway in Foxden Admin`, {
      "www-authenticate": "Bearer",
      "cache-control": "no-store",
    });
  }
  const info = rateLimitInfo("mcp", `${ctx.keyRef}:${ctx.user.id}`, MCP_LIMIT);
  if (!info.ok) {
    return problem(
      429,
      "Too Many Requests",
      `At most ${MCP_LIMIT.max} calls a minute for one person. Wait ${info.resetSeconds}s for the whole budget, or a second for the next call.`,
      { ...limitHeaders(info), "retry-after": String(info.resetSeconds), "cache-control": "no-store" },
    );
  }
  return { ctx, headers: limitHeaders(info) };
}
