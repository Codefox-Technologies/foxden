import { eq } from "drizzle-orm";
import { logAccessDecision } from "@codefox/shared/auth/grants.ts";
import { createSuiteUserAuth, type SuiteTokenVerifier } from "@codefox/shared/mcp/suite-token.ts";
import { decideAccess } from "@/lib/access/feed";
import { rateGate, SUITE_GATEWAY_KEY_ID } from "@/lib/api/gate";
import type { ApiKeyRow } from "@/lib/api/keys";
import { problem } from "@codefox/shared/http/problems";
import { env, type Env } from "@/lib/config/env";
import { db, type DbOrTx } from "@/lib/db/client";
import { users } from "@/lib/db/schema";

/**
 * The suite MCP gateway's per-call token: the only credential Pampas' /api/suite/tools
 * accepts (; `pfk_` keys are REST keys, for /api/v1).
 *
 * The `codefox` gateway (Admin) signs a JWS with the central issuer's keys —
 * typ `foxden-mcp+jwt` (the pre-rename `codefox-mcp+jwt` verifies too), aud `pampas`, at most 60 s, single use — and presents
 * it as the bearer. The resolution is the shared `createSuiteUserAuth`
 * (`@codefox/shared/mcp/suite-token.ts`); what is Pampas' is who the token is
 * and what it may do:
 *
 *  - **Only `app_user_id`.** The local user is the row the console linked to
 *    this identity, by id. Null or unknown refuses; there is no fallback to
 *    the email, which would land an unlinked identity on whichever account
 *    happens to carry that address.
 *  - **The ordinary role rule, not an admin gate.** Any user the id names
 *    acts with `readwrite` scope, as a person does in the app; a member and an
 *    agent (`users.kind = 'agent'`, always a member) are let in, and the
 *    admin-only tools check the user's live role themselves
 *    (`requireAdminKey`), so they refuse a member. Earlier the gate
 *    here admitted admins only, which shut out every agent. The
 *    access feed's decision applies as it does to a session.
 *  - **Off without the issuer.** With `CODEFOX_AUTH_ISSUER` unset there is no
 *    key to trust, and a JWS-shaped bearer is refused outright.
 *
 * The identity is a stand-in `ApiKeyRow` (never written) so the tools, the
 * rate limit and the audit rail see the shape they already know. Its id is the
 * constant `codefox_gateway`, so the rail's `keyRef` names the gateway (a
 * console `key.disable` on it parks the gateway on this box and nothing else)
 * while `identityRef` — `createdBy` — names the person.
 */

const GATEWAY_LABEL = "Codefox MCP gateway";

// One resolution per process (the shared kit's cache: JWKS and replay set),
// keyed on the issuer so a changed env (tests, a reconfigured box) gets its own.
const suite = createSuiteUserAuth({
  appId: "pampas",
  issuer: () => env().CODEFOX_AUTH_ISSUER,
  onRefuse: (code) => console.warn(`[mcp] suite token refused: ${code}`),
  findActiveUser: async (userId: string, dbx: DbOrTx) => {
    const [user] = await dbx
      .select({ id: users.id, email: users.email, role: users.role, kind: users.kind })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    if (!user) return null;
    if (!logAccessDecision(user.id, await decideAccess(user.id))) return null;
    return user;
  },
  toActor: (user, claims) => ({
    id: SUITE_GATEWAY_KEY_ID,
    label: `${GATEWAY_LABEL} (${user.email})`.slice(0, 64),
    digestSha256: "",
    createdBy: user.id,
    scope: "readwrite",
    lastUsedAt: null,
    revokedAt: null,
    createdAt: new Date(claims.iat * 1000),
  }),
});

/** The process's verifier, or null when this box has no central issuer. */
export function suiteTokenVerifier(
  e: Pick<Env, "CODEFOX_AUTH_ISSUER"> = env(),
): SuiteTokenVerifier | null {
  return suite.verifier(e.CODEFOX_AUTH_ISSUER ?? null);
}

/**
 * The credential, when it is JWS-shaped (a gateway token); null for anything
 * else. `credential` is what `readMcpCredential` read from the request.
 */
export function suiteBearer(credential: string | null): string | null {
  return credential && suite.looksLikeSuiteToken(credential) ? credential : null;
}

/**
 * Resolve a gateway token to the key-shaped identity its tool calls run as.
 * Null on every refusal; the reason is logged, never answered.
 */
export async function validateSuiteToken(
  token: string,
  verify: SuiteTokenVerifier | null = suiteTokenVerifier(),
  dbx: DbOrTx = db,
): Promise<ApiKeyRow | null> {
  return suite.resolve(token, verify, dbx);
}

/** `apiGate`'s twin for a gateway token: the same 401 problem, the same rate limit. */
export async function suiteGate(
  token: string,
): Promise<{ key: ApiKeyRow; headers: Record<string, string> } | Response> {
  const key = await validateSuiteToken(token);
  if (!key) {
    return problem(401, "Unauthorized", "This Codefox gateway token was not accepted", {
      "www-authenticate": "Bearer",
    });
  }
  return rateGate(key);
}
