/**
 * The reader-bound token (Library phase 4, design §7.6): what a product's `/api/suite/read` accepts as its
 * bearer, so Library can ask "may this person see these records" as that person and never as itself.
 *
 * Codefox Admin mints it (`/api/suite/read-token`, asked by Library's server and signed with Library's feed
 * secret) for one person, one product and one operation. It is the sign-in assertion's and the suite MCP token's
 * twin (same issuer, same Ed25519 keys and JWKS, same person claims: `sub`, `orgId`, `app_user_id`, `app_role`,
 * `grants`) with four things that keep it to its one job:
 *
 * - **its own `typ`** (`codefox-read+jwt`). The sign-in verifier pins `JWT` and the MCP gateway's pins
 *   `codefox-mcp+jwt`, so none of the three is ever accepted as another.
 * - **`azp`**, the product that asked for it, which must be one of {@link SUITE_READ_REQUESTERS}.
 * - **`op`**, the one operation it allows, which must equal the operation in the request body it came with.
 * - **a 60-second ceiling and single use**, keyed on `jti` in this process.
 *
 * A token without the person's id in the receiving product (`app_user_id`) is refused: every product resolves the
 * reader strictly by it, never by email.
 */
import { createAssertionClient } from "../assertions/client.ts";
import type { AssertionClaims, AssertionErrorCode } from "../assertions/types.ts";
import type { AppId } from "../contracts/events.ts";
import { SUITE_READ_OPS, SUITE_READ_REQUESTERS, type SuiteReadOp, type SuiteReadRequester } from "../contracts/suite-graph.ts";

export const SUITE_READ_TOKEN_TYP = "codefox-read+jwt";
export const SUITE_READ_TOKEN_MAX_SECONDS = 60;

export interface ReaderTokenClaims extends AssertionClaims {
  /** The person in the receiving product: always set on a token that verified. */
  app_user_id: string;
  /** The product that asked Admin for it. */
  azp: SuiteReadRequester;
  /** The one operation it allows. */
  op: SuiteReadOp;
}

export type ReaderTokenResult =
  | { ok: true; claims: ReaderTokenClaims }
  | { ok: false; code: AssertionErrorCode | "replayed" | "azp_mismatch" | "op_mismatch" };

/** The payload of a JWS whose signature has already been checked. */
function payloadOf(jws: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(jws.split(".")[1] ?? "", "base64url").toString("utf8"));
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export function createReaderTokenVerifier(opts: { issuer: string; appId: AppId; fetchImpl?: typeof fetch; clock?: () => Date }) {
  const clock = opts.clock ?? (() => new Date());
  const client = createAssertionClient({ ...opts, typ: SUITE_READ_TOKEN_TYP });
  /** jti → exp (epoch seconds). Pruned on every verify; bounded by the 60 s ceiling. */
  const seen = new Map<string, number>();

  /** Verifies `bearer` for the operation the request's body names (read from the parsed body, never from the token). */
  return async function verifyReaderToken(bearer: string, expected: { op: SuiteReadOp }): Promise<ReaderTokenResult> {
    const result = await client.verify(bearer);
    if (!result.ok) return result;
    const { claims } = result;
    if (claims.exp - claims.iat > SUITE_READ_TOKEN_MAX_SECONDS) return { ok: false, code: "lifetime_too_long" };
    if (!claims.app_user_id) return { ok: false, code: "claims_invalid" };
    const { azp, op } = payloadOf(bearer);
    if (typeof azp !== "string" || !(SUITE_READ_REQUESTERS as readonly string[]).includes(azp)) return { ok: false, code: "azp_mismatch" };
    if (typeof op !== "string" || !(SUITE_READ_OPS as readonly string[]).includes(op) || op !== expected.op) return { ok: false, code: "op_mismatch" };
    const now = Math.floor(clock().getTime() / 1000);
    for (const [jti, exp] of seen) if (exp < now - 120) seen.delete(jti);
    if (seen.has(claims.jti)) return { ok: false, code: "replayed" };
    seen.set(claims.jti, claims.exp);
    return { ok: true, claims: { ...claims, app_user_id: claims.app_user_id, azp: azp as SuiteReadRequester, op: op as SuiteReadOp } };
  };
}

export type ReaderTokenVerifier = ReturnType<typeof createReaderTokenVerifier>;
