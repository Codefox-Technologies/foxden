import { readMcpCredential } from "@codefox/shared/mcp/credential.ts";
import { createSuiteUserAuth, SUITE_GATEWAY_KEY_REF } from "@codefox/shared/mcp/suite-token.ts";
import type { ApiKeyRow } from "@/lib/api/keys";
import { problem } from "@codefox/shared/http/problems";

/**
 * The only credential POST /api/suite/tools accepts is the gateway's per-call token (audience `corsac`, at
 * most 60 s, single use, resolved strictly by `app_user_id`, never by email). A `csk_` key is refused here.
 * The user acts as a full-scope key of theirs would. The label is the user's own name, because the evidence
 * chain records it as the actor. A deactivated user, and anyone Admin's access feed denies, is refused. Every
 * refusal is a bare `Bearer` 401.
 */

/**
 * The audit rail's `keyRef` for the gateway. The shared rail also matches the older `suite-gateway`, so an old
 * park still holds.
 */
export const SUITE_GATEWAY_KEY_ID = SUITE_GATEWAY_KEY_REF;

export interface SuiteAuthOptions {
  /** Null when central sign-in is not configured. */
  issuer: () => string | null;
  findUser: (id: string) => Promise<{ id: string; name?: string | null; deactivatedAt: Date | null } | null>;
  /** A person Admin has revoked gets no actor from a token Admin minted before the revocation. */
  allowAccess: (userId: string) => Promise<boolean>;
  fetchImpl?: typeof fetch;
}

function refused(): Response {
  const res = problem(401, "Unauthorized", "Corsac's MCP server is reached only through the codefox suite gateway");
  res.headers.set("WWW-Authenticate", "Bearer");
  return res;
}

export function createMcpAuthenticate(
  opts: SuiteAuthOptions,
): (req: Request) => Promise<ApiKeyRow | Response> {
  const suite = createSuiteUserAuth({
    appId: "corsac",
    issuer: opts.issuer,
    fetchImpl: opts.fetchImpl,
    findActiveUser: async (id) => {
      const user = await opts.findUser(id);
      if (!user || user.deactivatedAt) return null;
      return (await opts.allowAccess(user.id)) ? user : null;
    },
    toActor: (user, claims) => ({
      id: SUITE_GATEWAY_KEY_ID,
      label: user.name?.trim() || "Codefox suite gateway",
      digestSha256: "",
      createdBy: user.id,
      scope: "full",
      expiresAt: null,
      lastUsedAt: null,
      revokedAt: null,
      createdAt: new Date(claims.iat * 1000),
    }),
  });

  return async (req) => {
    // The reader never falls through from a bad Authorization to another header.
    const bearer = readMcpCredential((name) => req.headers.get(name));
    if (!bearer || !suite.looksLikeSuiteToken(bearer)) return refused();

    return (await suite.resolve(bearer)) ?? refused();
  };
}
