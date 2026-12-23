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
 * The gateway signs a single-use token of at most 60 s for audience `recall`. The user is only the row linked
 * by `app_user_id`: never matched by email, which could land an unlinked identity on somebody's account. Org,
 * email and role come from the live `users` row, and a deactivated account is refused. Without
 * `CODEFOX_AUTH_ISSUER` it is off. `tokenId` is the gateway's one keyRef, so a `key.disable` on it parks the
 * gateway here.
 */

/** Always the linked local user, with the gateway's keyRef. */
export interface McpAuthCtx {
  userId: string;
  orgId: string;
  email: string;
  role: "admin" | "member";
  clientName: string;
  /** The audit rail's keyRef: `foxden_gateway`. */
  tokenId: string;
}

export const SUITE_GATEWAY_TOKEN_ID = SUITE_GATEWAY_KEY_REF;
const SUITE_GATEWAY_CLIENT_NAME = "Codefox MCP gateway";

type Env = Record<string, string | undefined>;

// One verifier per process (it holds the replay set), keyed on the issuer.
const suite = createSuiteAuth({
  appId: "recall",
  issuer: () => (codefoxConfigured(process.env) ? process.env.CODEFOX_AUTH_ISSUER : null),
});

/** Null when this box has no central issuer. */
export function suiteTokenVerifier(env: Env = process.env): SuiteTokenVerifier | null {
  if (!codefoxConfigured(env)) return null;
  return suite.verifier(env.CODEFOX_AUTH_ISSUER ?? null);
}

export { looksLikeSuiteToken };

/**
 * Null on every refusal: the route answers the usual 401. Throws only without DATABASE_URL, which the route
 * answers with a 501.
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
