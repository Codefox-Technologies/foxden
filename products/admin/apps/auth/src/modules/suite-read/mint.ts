import { SUITE_READ_TOKEN_MAX_SECONDS, SUITE_READ_TOKEN_TYP } from "@codefox/shared/auth/reader-token.ts";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import {
  SUITE_MINT_REFUSALS,
  buildSuiteMintAnswer,
  suiteMintKey,
  type SuiteMintAnswer,
  type SuiteMintAsk,
  type SuiteMintRefusal,
  type SuiteMintRequest,
  type SuiteMintResult,
  type SuiteReadRequester,
} from "@codefox/shared/contracts/suite-graph.ts";
import { rateLimit } from "@codefox/shared/http/rate-limit.ts";
import { newId } from "@/common/ids";
import { env } from "@/config/env";
import type { Db } from "@/db/client";
import { grantsForIdentity } from "@/modules/grants/service";
import { activeSigningKey, ensureKeyring, type ActiveSigningKey } from "@/modules/keys/service";
import {
  assertIssuanceFloor,
  identityForAppUser,
  resolveAppUserId,
  signClaims,
  type AssertionClaims,
} from "@/modules/oidc/issuance";

/**
 * Minting reader-bound tokens (Library phase 4, design §7.6): one per ask, for
 * one person, one product and one operation, so Library can ask Fennec, Arctic
 * or Corsac "may this person see these records" as that person.
 *
 * The person is whoever the requester's own user id is linked to in
 * `app_identities`, never an address. The issuance floor runs for the
 * requester's app and for the target (active identity, active organisation, a
 * live grant to each, home-org-only apps), and the person's id in the target
 * is the token's `app_user_id`; without one the ask is `not_linked`.
 *
 * **An agent identity gets tokens only through its own grants.** Nothing here
 * reads an agent's owner: the floor is the resolved identity's, so a scope
 * given to an agent later applies to suite reads with no change here.
 *
 * Each token is signed fresh with the sign-in keys and stored nowhere, and no
 * row is written per token: what is kept is two in-process counters.
 */

/** One person's tokens a minute, every requester and product together (in process, like MCP's 120 a minute). */
export const READ_TOKENS_PER_MINUTE = 120;
const RATE_BUCKET = "suite-read-token";

const counts = { minted: 0, refused: {} as Partial<Record<SuiteMintRefusal, number>> };

/** Tokens minted and refused (by code) since this process started. */
export function suiteReadCounts(): { minted: number; refused: Partial<Record<SuiteMintRefusal, number>> } {
  return { minted: counts.minted, refused: { ...counts.refused } };
}

function tally(result: SuiteMintResult): void {
  if (result.ok) counts.minted++;
  else counts.refused[result.refused] = (counts.refused[result.refused] ?? 0) + 1;
}

/** The floor's codes are the contract's; anything else it might ever say is still a no. */
const refusal = (code: string): SuiteMintRefusal =>
  (SUITE_MINT_REFUSALS as readonly string[]).includes(code) ? (code as SuiteMintRefusal) : "no_grant";

type Floor = { role: string; email: string; name: string | null; orgId: string };
type Subject = { ok: true; floor: Floor; appUserId: string } | { ok: false; refused: SuiteMintRefusal };

async function resolveSubject(db: Db, identityId: string, app: AppId): Promise<Subject> {
  const floor = await assertIssuanceFloor(db, identityId, app);
  if (!floor.ok) return { ok: false, refused: refusal(floor.code) };
  const appUserId = await resolveAppUserId(db, identityId, app);
  if (!appUserId) return { ok: false, refused: "not_linked" };
  return { ok: true, floor, appUserId };
}

/**
 * Answers one mint call: one result per ask, in the ask's order. A requester
 * id linked to nobody refuses every ask as `not_linked`.
 */
export async function mintReaderTokens(
  db: Db,
  requester: SuiteReadRequester,
  request: SuiteMintRequest,
  now: () => Date = () => new Date(),
): Promise<SuiteMintAnswer> {
  const identityId = await identityForAppUser(db, requester, request.appUserId);
  const mint = identityId
    ? readerMinter(db, identityId, requester, now)
    : async (): Promise<SuiteMintResult> => ({ ok: false, refused: "not_linked" });
  const results = new Map<string, SuiteMintResult>();
  for (const ask of request.asks) {
    const result = await mint(ask);
    tally(result);
    results.set(suiteMintKey(ask.app, ask.op), result);
  }
  return buildSuiteMintAnswer(request, results);
}

/**
 * One call's minter. What the tokens say about the person, and the key, are
 * read once per call and never kept past it, so a grant revoked in the
 * console stops the next call.
 */
function readerMinter(db: Db, identityId: string, requester: SuiteReadRequester, now: () => Date) {
  const issuer = env().APP_ORIGIN.replace(/\/+$/, "");
  const subjects = new Map<AppId, Promise<Subject>>();
  const subject = (app: AppId) => {
    let s = subjects.get(app);
    if (!s) subjects.set(app, (s = resolveSubject(db, identityId, app)));
    return s;
  };
  let grants: Promise<Array<{ app: string; role: string }>> | null = null;
  let key: Promise<ActiveSigningKey> | null = null;

  return async (ask: SuiteMintAsk): Promise<SuiteMintResult> => {
    if (!rateLimit(RATE_BUCKET, identityId, { max: READ_TOKENS_PER_MINUTE, windowMs: 60_000 })) {
      return { ok: false, refused: "rate_limited" };
    }
    const own = await subject(requester);
    if (!own.ok) return own;
    const target = await subject(ask.app);
    if (!target.ok) return target;
    grants ??= grantsForIdentity(db, identityId).then((gs) => gs.map((g) => ({ app: g.app, role: g.role })));
    key ??= ensureKeyring(db).then(() => activeSigningKey(db));
    const [g, k] = await Promise.all([grants, key]);
    const claims = readerTokenClaims({ identityId, app: ask.app, now: now(), floor: target.floor, appUserId: target.appUserId, grants: g });
    return { ok: true, token: await signClaims(k, issuer, claims, SUITE_READ_TOKEN_TYP, { azp: requester, op: ask.op }) };
  };
}

/** The person claims, pure: the sign-in assertion's, for the target, with a 60-second life and a fresh `jti`. */
export function readerTokenClaims(input: {
  identityId: string;
  app: AppId;
  now: Date;
  floor: Floor;
  appUserId: string;
  grants: Array<{ app: string; role: string }>;
}): AssertionClaims {
  const iat = Math.floor(input.now.getTime() / 1000);
  return {
    aud: input.app,
    sub: input.identityId,
    jti: newId("srt"),
    iat,
    exp: iat + SUITE_READ_TOKEN_MAX_SECONDS,
    email: input.floor.email,
    name: input.floor.name,
    orgId: input.floor.orgId,
    app_user_id: input.appUserId,
    app_role: input.floor.role,
    grants: input.grants,
  };
}
