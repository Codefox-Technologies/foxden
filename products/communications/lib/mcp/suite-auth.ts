import { eq } from "drizzle-orm";
import { createSuiteUserAuth, SUITE_GATEWAY_KEY_REF, type SuiteTokenVerifier } from "@codefox/shared/mcp/suite-token.ts";
import type { KeyActor } from "@/lib/auth/types";
import { config } from "@/lib/config";
import type { Database } from "@/lib/db/client";
import { users } from "@/lib/db/schema";

/**
 * The `codefox` suite gateway's per-call token: the only credential Culpeo's /api/suite/tools accepts.
 *
 * Admin signs a JWS with the central issuer's keys (typ `foxden-mcp+jwt` (the pre-rename `codefox-mcp+jwt` verifies too), aud `communications`, at most 60 s,
 * single use) and presents it as the bearer. The resolution is the shared one (`createSuiteUserAuth`); what is
 * Culpeo's is who the token is and what it may do, the same rules Corsac and Pampas keep:
 *
 *  - **Only `app_user_id`.** The local user is the row Admin linked to this identity, by id, and active. Null or
 *    unknown refuses; there is no fallback to the email.
 *  - **What that user may do on their own screens, nothing more.** Every tool calls the access-controlled service
 *    the browser calls, so a member stays a member. The access feed's decision applies after this, in
 *    `requireGatewayActor`.
 *  - **Off without the issuer.** With `CODEFOX_AUTH_ISSUER` unset there is no key to trust and a JWS-shaped bearer
 *    is refused outright.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// One resolution per process (the shared kit's cache: JWKS and replay set), keyed on the issuer so a changed env gets its own.
const suite = createSuiteUserAuth({
  appId: "communications",
  issuer: () => config().CODEFOX_AUTH_ISSUER,
  onRefuse: (code) => console.warn(`[mcp] suite token refused: ${code}`),
  // `db: Database` fixes the factory's `Ctx` (the handle `resolveSuiteActor`
  // passes through `resolve`); unannotated, `Ctx` infers its default, `undefined`.
  findActiveUser: async (userId: string, db: Database) => {
    // `users.id` is a uuid: anything else would be a database error, not a refusal.
    if (!UUID.test(userId)) return null;
    const [user] = await db
      .select({ id: users.id, email: users.email, name: users.name, role: users.role, status: users.status })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    return user && user.status === "active" ? user : null;
  },
  toActor: (user) => ({
    ...user,
    role: user.role as KeyActor["role"],
    status: user.status as KeyActor["status"],
    keyId: SUITE_GATEWAY_KEY_ID,
  }),
});

/** The process's verifier, or null when this box has no central issuer. */
export function suiteTokenVerifier(issuerSetting: string | undefined = config().CODEFOX_AUTH_ISSUER): SuiteTokenVerifier | null {
  return suite.verifier(issuerSetting ?? null);
}

export const isSuiteBearer = suite.looksLikeSuiteToken;

/** The audit rail's `keyRef` for a call that arrived through the suite gateway (the suite's one spelling). */
export const SUITE_GATEWAY_KEY_ID = SUITE_GATEWAY_KEY_REF;

/** A gateway token as the actor its tool calls run as, or null on every refusal (logged, never answered). */
export async function resolveSuiteActor(
  db: Database,
  token: string,
  verify: SuiteTokenVerifier | null = suiteTokenVerifier(),
): Promise<KeyActor | null> {
  return suite.resolve(token, verify, db);
}
