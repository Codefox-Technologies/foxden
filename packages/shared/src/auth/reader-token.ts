/**
 * What a product's `/api/suite/read` accepts as its bearer, so Library asks as the person and never as itself.
 * Same issuer and keys as the sign-in assertion, kept apart by:
 * - its own `typ` (`codefox-read+jwt`), so it is never accepted as another token;
 * - `azp`, the asking product, one of {@link SUITE_READ_REQUESTERS};
 * - `op`, which must equal the operation in the request body;
 * - the grant (`SUITE_READ_GRANTS`), checked here too, so no target trusts the minting alone;
 * - a 60-second ceiling and single use on `jti`, in this process.
 * A token without `app_user_id` is refused: resolve the reader by it, never by email.
 */
import { createAssertionClient } from "../assertions/client.ts";
import type { AssertionClaims, AssertionErrorCode } from "../assertions/types.ts";
import type { AppId } from "../contracts/events.ts";
import { readGranted, SUITE_READ_OPS, SUITE_READ_REQUESTERS, type SuiteReadOp, type SuiteReadRequester } from "../contracts/suite-graph.ts";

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
  | { ok: false; code: AssertionErrorCode | "replayed" | "azp_mismatch" | "op_mismatch" | "not_granted" };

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

  /** `op` comes from the parsed request body, never from the token. */
  return async function verifyReaderToken(bearer: string, expected: { op: SuiteReadOp }): Promise<ReaderTokenResult> {
    const result = await client.verify(bearer);
    if (!result.ok) return result;
    const { claims } = result;
    if (claims.exp - claims.iat > SUITE_READ_TOKEN_MAX_SECONDS) return { ok: false, code: "lifetime_too_long" };
    if (!claims.app_user_id) return { ok: false, code: "claims_invalid" };
    const { azp, op } = payloadOf(bearer);
    if (typeof azp !== "string" || !(SUITE_READ_REQUESTERS as readonly string[]).includes(azp)) return { ok: false, code: "azp_mismatch" };
    if (typeof op !== "string" || !(SUITE_READ_OPS as readonly string[]).includes(op) || op !== expected.op) return { ok: false, code: "op_mismatch" };
    if (!readGranted(azp, op, opts.appId)) return { ok: false, code: "not_granted" };
    const now = Math.floor(clock().getTime() / 1000);
    for (const [jti, exp] of seen) if (exp < now - 120) seen.delete(jti);
    if (seen.has(claims.jti)) return { ok: false, code: "replayed" };
    seen.set(claims.jti, claims.exp);
    return { ok: true, claims: { ...claims, app_user_id: claims.app_user_id, azp: azp as SuiteReadRequester, op: op as SuiteReadOp } };
  };
}

export type ReaderTokenVerifier = ReturnType<typeof createReaderTokenVerifier>;
