import "server-only";
import {
  createSuiteAuth,
  looksLikeSuiteToken,
  SUITE_GATEWAY_KEY_REF,
  type SuiteTokenVerifier,
} from "@codefox/shared/mcp/suite-token.ts";
import { getDb } from "./db";
import { codefoxConfigured } from "./deployment";

/**
 * The suite MCP gateway's per-call token, accepted at Arctic's /api/mcp.
 *
 * The `codefox` gateway (Admin) signs a JWS with the central issuer's keys —
 * typ `foxden-mcp+jwt` (the pre-rename `codefox-mcp+jwt` verifies too), aud `recall`, at most 60 s, single use — and presents
 * it as the bearer. The verifier is the shared one
 * (`@codefox/shared/mcp/suite-token.ts`); what is Arctic's is who the token is:
 *
 *  - **Only `app_user_id`.** The local user is the row the console linked to
 *    this identity, by id. Null or unknown refuses; there is no fallback to
 *    matching the email, which would let an unlinked identity land on
 *    whichever account happens to carry that address.
 *  - **The same authority the user has in the web app, nothing more.**
 *    Org, email and role come from the live `users` row, and a deactivated
 *    account is refused.
 *  - **Off without the issuer.** With `CODEFOX_AUTH_ISSUER` unset there is no
 *    key to trust, and a JWS-shaped bearer is refused outright.
 *
 * `tokenId` is the fleet's one gateway keyRef (`foxden_gateway`, from the
 * shared kit), so the audit rail's `keyRef` names the gateway (and a console
 * `key.disable` on it parks the gateway on this box) rather than minting a new
 * "key" per 60-second token. The verifier and its cache are `createSuiteAuth`.
 */

/**
 * The identity every MCP tool call runs as. The gateway token is the only way
 * in (Arctic's own MCP OAuth server is gone), so this is always the linked
 * local user with the gateway's keyRef.
 */
export interface McpAuthCtx {
  userId: string;
  orgId: string;
  email: string;
  role: "admin" | "member";
  /** Display name of the caller, always the gateway now. */
  clientName: string;
  /** The audit rail's keyRef: `foxden_gateway`. */
  tokenId: string;
}

export const SUITE_GATEWAY_TOKEN_ID = SUITE_GATEWAY_KEY_REF;
const SUITE_GATEWAY_CLIENT_NAME = "Codefox MCP gateway";

type Env = Record<string, string | undefined>;

// One verifier per process (the shared kit's cache: its JWKS and replay set),
// keyed on the issuer so a changed env (tests, a reconfigured box) gets its own.
const suite = createSuiteAuth({
  appId: "recall",
  issuer: () => (codefoxConfigured(process.env) ? process.env.CODEFOX_AUTH_ISSUER : null),
});

/** The process's verifier, or null when this box has no central issuer. */
export function suiteTokenVerifier(env: Env = process.env): SuiteTokenVerifier | null {
  if (!codefoxConfigured(env)) return null;
  return suite.verifier(env.CODEFOX_AUTH_ISSUER ?? null);
}

export { looksLikeSuiteToken };

/**
 * Resolve a gateway token to the identity its tool calls run as. Null on every
 * refusal (the route answers the normal 401). Throws only when DATABASE_URL is
 * unset, the "MCP is off" signal the route answers with a 501.
 */
export async function validateSuiteToken(
  token: string,
  verify: SuiteTokenVerifier | null = suiteTokenVerifier()
): Promise<McpAuthCtx | null> {
  if (!verify) return null;
  const db = getDb();
  if (!db) throw new Error("MCP requires DATABASE_URL");
  const result = await suite.authenticate(token, verify);
  if (!result.ok) {
    console.warn(`[mcp] suite token refused: ${result.code}`);
    return null;
  }
  const userId = result.appUserId;
  const [row] = await db<
    { id: string; org_id: string; email: string; role: string | null; deactivated_at: string | null }[]
  >`select id, org_id, email, role, deactivated_at from users where id = ${userId} limit 1`;
  if (!row || row.deactivated_at) return null;
  return {
    userId: row.id,
    orgId: row.org_id,
    email: row.email,
    role: row.role === "admin" ? "admin" : "member",
    clientName: SUITE_GATEWAY_CLIENT_NAME,
    tokenId: SUITE_GATEWAY_TOKEN_ID,
  };
}
