import { createSuiteUserAuth, looksLikeSuiteToken, SUITE_GATEWAY_KEY_REF } from "@codefox/shared/mcp/suite-token.ts";

export interface AuthenticatedCaller {
  userId: string;
  role: string;
  /** `keyRef` in the fleet-wide audit rail: `SUITE_GATEWAY_KEY_ID` for every call. */
  keyId: string;
}

/**
 * Only the suite gateway's per-call token (`@codefox/shared/mcp/suite-token.ts`): an `fmk_` key or any
 * other bearer is refused. The JWS (aud `fennec`, 60 s at most, single use) is resolved strictly by
 * `app_user_id`, never by email, to a live Fennec user with their own role and no more. With
 * `CODEFOX_AUTH_ISSUER` unset every token is refused. Any refusal is `null`, which the endpoint turns into
 * its bare 401.
 */

/** Older rows say `suite-gateway`; the directive service matches both. */
export const SUITE_GATEWAY_KEY_ID = SUITE_GATEWAY_KEY_REF;

export interface SuiteAuthOptions {
  /** CODEFOX_AUTH_ISSUER, or null when central sign-in is not configured. */
  issuer: () => string | null;
  findUser: (id: string) => Promise<{ id: string; role: string; disabledAt: Date | null } | null>;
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
