import { createSuiteUserAuth, looksLikeSuiteToken, SUITE_GATEWAY_KEY_REF } from "@codefox/shared/mcp/suite-token.ts";
import type { AuthenticatedCaller } from "./http-server";

/**
 * Bearer auth for `/mcp`: the `codefox` suite MCP gateway's per-call token
 * (`@codefox/shared/mcp/suite-token.ts`) and nothing else.
 * people reach Fennec's tools only through the gateway (Admin
 * `/api/suite/mcp`), so an `fmk_` key or any other bearer is refused here.
 *
 * A JWS is resolved by the shared `createSuiteUserAuth` (typ `foxden-mcp+jwt` (the pre-rename `codefox-mcp+jwt` verifies too), aud `fennec`, ≤60 s, single
 * use, strictly by `app_user_id` — never by email) to a live Fennec user,
 * who then gets the same caller a key of theirs would: their id and role, no
 * more. `keyId` is `SUITE_GATEWAY_KEY_ID` (the fleet's `foxden_gateway`), so
 * the audit rail names the user and records that the call came through the
 * gateway. With `CODEFOX_AUTH_ISSUER` unset every token is refused.
 *
 * Any refusal is `null`, which the transport turns into its usual 401.
 */

/**
 * The audit rail's `keyRef` for a call that arrived through the suite gateway.
 * It was `suite-gateway` earlier; the directive service matches both.
 */
export const SUITE_GATEWAY_KEY_ID = SUITE_GATEWAY_KEY_REF;

export interface SuiteAuthOptions {
  /** CODEFOX_AUTH_ISSUER, or null when central sign-in is not configured. */
  issuer: () => string | null;
  findUser: (id: string) => Promise<{ id: string; role: string; disabledAt: Date | null } | null>;
  /** Codefox Auth's access decision (`decideAccess(...).allow`). */
  allowAccess: (userId: string) => Promise<boolean>;
  fetchImpl?: typeof fetch;
}

export function createSuiteAwareAuthenticate(
  opts: SuiteAuthOptions,
): (token: string) => Promise<AuthenticatedCaller | null> {
  const suite = createSuiteUserAuth({
    appId: "fennec",
    issuer: opts.issuer,
    fetchImpl: opts.fetchImpl,
    findActiveUser: async (id) => {
      const user = await opts.findUser(id);
      if (!user || user.disabledAt) return null;
      if (!(await opts.allowAccess(user.id))) return null;
      return user;
    },
    toActor: (user) => ({ userId: user.id, role: user.role, keyId: SUITE_GATEWAY_KEY_ID }),
  });

  return async (token) => {
    if (!looksLikeSuiteToken(token)) return null;
    return suite.resolve(token);
  };
}
