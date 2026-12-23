import { createSuiteUserAuth, SUITE_GATEWAY_KEY_REF } from "@codefox/shared/mcp/suite-token.ts";
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { users } from "@/lib/db/schema";

/**
 * CC-25: the `foxden` suite gateway's per-call token (`@codefox/shared/mcp/suite-token.ts`), the only credential
 * /api/suite/tools accepts (Cape's own keys and OAuth were retired), as Corsac accepts it (`products/corsac/lib/mcp/suite-auth.ts`). A JWS signed by the central
 * issuer (CODEFOX_AUTH_ISSUER), `typ` foxden-mcp+jwt (the pre-rename `codefox-mcp+jwt` verifies too), `aud` cape, at most 60 s, single use, resolved strictly by its
 * `app_user_id` — Cape's own user id, from Admin's link — never by email, to an active Cape user, who then acts with
 * exactly their Cape role. The token's own role claim is Admin's grant word and decides nothing here. The resolution
 * is the shared `createSuiteUserAuth`; what is Cape's is the lookup (an active user row) and the `User` it hands back,
 * which the caller stamps with the gateway key id.
 *
 * The audit `keyRef` is the fleet's `foxden_gateway`. It was `suite-gateway` earlier; the shared rail
 * matches both, so a row parked under the old spelling still parks the gateway.
 */
export const SUITE_GATEWAY_KEY_ID = SUITE_GATEWAY_KEY_REF;

export function createSuiteAuth(opts: { issuer: () => string | null; fetchImpl?: typeof fetch }) {
  const suite = createSuiteUserAuth({
    appId: "cape",
    issuer: opts.issuer,
    fetchImpl: opts.fetchImpl,
    findActiveUser: async (id) => {
      const [user] = await db.select().from(users).where(and(eq(users.id, id), isNull(users.deactivatedAt)));
      return user ?? null;
    },
    toActor: (user) => user,
  });
  return {
    looksLikeSuiteToken: suite.looksLikeSuiteToken,
    /** The Cape user the token names, or null for any refusal. */
    verify: (token: string) => suite.resolve(token),
  };
}
