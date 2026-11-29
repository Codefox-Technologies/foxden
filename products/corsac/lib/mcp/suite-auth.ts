import { readMcpCredential } from "@codefox/shared/mcp/credential.ts";
import { createSuiteUserAuth, SUITE_GATEWAY_KEY_REF } from "@codefox/shared/mcp/suite-token.ts";
import type { ApiKeyRow } from "@/lib/api/keys";
import { problem } from "@codefox/shared/http/problems";

/**
 * The only credential POST /api/mcp accepts: the `codefox` suite MCP
 * gateway's per-call token (`@codefox/shared/mcp/suite-token.ts`). Since
 * the endpoint is the gateway's backend and nothing else: a `csk_`
 * key (pasted or OAuth-issued) is refused here and stays a REST credential on
 * /api/v1 (`requireApiKey`).
 *
 * The credential is read by `readMcpCredential` (Authorization: Bearer,
 * x-api-key or x-auth-token). It is resolved by the shared
 * `createSuiteUserAuth` (typ `foxden-mcp+jwt` (the pre-rename `codefox-mcp+jwt` verifies too), aud `corsac`, at most 60 s,
 * single use, strictly by `app_user_id`, never by email) to an active Corsac
 * user, who then acts through the identity a full-scope key of theirs would:
 * an `ApiKeyRow` created by them, scope `full`. Its id is
 * `SUITE_GATEWAY_KEY_ID`, so the audit rail's `keyRef` records the gateway
 * and `identityRef` names the user. Its label is the user's own name, which is
 * what the evidence chain records as the actor of a document the call creates
 * or sends (the person's or the agent identity's own name, not the gateway's). What is Corsac's here is the
 * refuse filter (`findUser` minus its deactivated rows and anyone Admin's access feed denies) and the actor row.
 *
 * Any refusal, including every call while CODEFOX_AUTH_ISSUER is unset, is a
 * bare `Bearer` 401.
 */

/**
 * The synthetic key id (audit `keyRef`) for a call through the suite gateway:
 * the fleet's `foxden_gateway`. It was `suite-gateway` earlier; the
 * shared rail matches both, so an old park still holds.
 */
export const SUITE_GATEWAY_KEY_ID = SUITE_GATEWAY_KEY_REF;

export interface SuiteAuthOptions {
  /** CODEFOX_AUTH_ISSUER, or null when central sign-in is not configured. */
  issuer: () => string | null;
  findUser: (id: string) => Promise<{ id: string; name?: string | null; deactivatedAt: Date | null } | null>;
  /**
   * Codefox Admin's access decision for the user (`decideAccess(id).allow`), as Fennec and Pampas run it: a person
   * Admin has revoked gets no full-scope actor from a token Admin minted before the revocation.
   */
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
    // The gateway sends Authorization: Bearer; the shared reader also takes
    // x-api-key or x-auth-token, and never falls through from a bad
    // Authorization to another header.
    const bearer = readMcpCredential((name) => req.headers.get(name));
    if (!bearer || !suite.looksLikeSuiteToken(bearer)) return refused();

    return (await suite.resolve(bearer)) ?? refused();
  };
}
