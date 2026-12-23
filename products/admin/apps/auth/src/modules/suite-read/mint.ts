import { SUITE_READ_TOKEN_MAX_SECONDS, SUITE_READ_TOKEN_TYP } from "@codefox/shared/auth/reader-token.ts";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import {
  SUITE_MINT_REFUSALS,
  buildSuiteMintAnswer,
  readGranted,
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
import { writeAudit } from "@/modules/audit/service";
import { grantsForIdentity } from "@/modules/grants/service";
import { activeSigningKey, ensureKeyring, type ActiveSigningKey } from "@/modules/keys/service";
import {
  assertIssuanceFloor,
  identityForAppUser,
  resolveAppUserId,
  signClaims,
  type AssertionClaims,
} from "@/modules/oidc/issuance";
import { checkPresence } from "./presence";
import { STANDING_READ_ACTIONS } from "./standing";

/**
 * One token per ask, for one person, one product and one operation. The person is whoever the requester's own
 * user id is linked to in `app_identities`, never an address. The issuance floor runs for the requester's app
 * and for the target.
 * **An agent gets tokens only through its own grants**: nothing here reads its owner.
 * **Reading as a person needs that person** (`presence.ts`): without a presence that verifies, every ask is
 * `no_presence` before anything else is read. Unattended, the person's standing grant stands in for them, and
 * each token is an entry in their own activity, the only row written per token.
 */

/** Every requester and product together, in process. */
export const READ_TOKENS_PER_MINUTE = 120;
const RATE_BUCKET = "suite-read-token";

const counts = { minted: 0, refused: {} as Partial<Record<SuiteMintRefusal, number>> };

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

/** One result per ask, in the ask's order. A requester id linked to nobody refuses every ask as `not_linked`. */
export async function mintReaderTokens(
  db: Db,
  requester: SuiteReadRequester,
  request: SuiteMintRequest,
  now: () => Date = () => new Date(),
): Promise<SuiteMintAnswer> {
  const identityId = await identityForAppUser(db, requester, request.appUserId);
  const presence = await checkPresence(db, { requester, identityId, appUserId: request.appUserId, presence: request.presence, now: now() });
  const mint = !presence.ok
    ? async (): Promise<SuiteMintResult> => ({ ok: false, refused: presence.refused })
    : identityId
      ? readerMinter(db, identityId, requester, now, presence.unattended)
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
 * What the tokens say about the person, and the key, are read once per call and never kept past it, so a
 * revoked grant stops the next call.
 */
function readerMinter(db: Db, identityId: string, requester: SuiteReadRequester, now: () => Date, unattended = false) {
  const issuer = env().APP_ORIGIN.replace(/\/+$/, "");
  const subjects = new Map<AppId, Promise<Subject>>();
  const subject = (app: AppId) => {
    let s = subjects.get(app);
    if (!s) subjects.set(app, (s = resolveSubject(db, identityId, app)));
    return s;
  };
  let grants: Promise<Array<{ app: string; role: string }>> | null = null;
  let key: Promise<ActiveSigningKey> | null = null;
  // Unattended, a floor refusal means what the standing grant rests on is gone. An id the person never had stays
  // `not_linked`.
  const floorRefusal = (refused: SuiteMintRefusal): SuiteMintResult => ({
    ok: false,
    refused: unattended && refused !== "not_linked" ? "no_standing_grant" : refused,
  });

  return async (ask: SuiteMintAsk): Promise<SuiteMintResult> => {
    // The gate refused this already; a minter never signs one whoever calls it.
    if (!readGranted(requester, ask.op, ask.app)) return { ok: false, refused: "no_grant" };
    if (!rateLimit(RATE_BUCKET, identityId, { max: READ_TOKENS_PER_MINUTE, windowMs: 60_000 })) {
      return { ok: false, refused: "rate_limited" };
    }
    const own = await subject(requester);
    if (!own.ok) return floorRefusal(own.refused);
    const target = await subject(ask.app);
    if (!target.ok) return floorRefusal(target.refused);
    grants ??= grantsForIdentity(db, identityId).then((gs) => gs.map((g) => ({ app: g.app, role: g.role })));
    key ??= ensureKeyring(db).then(() => activeSigningKey(db));
    const [g, k] = await Promise.all([grants, key]);
    const claims = readerTokenClaims({ identityId, app: ask.app, now: now(), floor: target.floor, appUserId: target.appUserId, grants: g });
    const token = await signClaims(k, issuer, claims, SUITE_READ_TOKEN_TYP, { azp: requester, op: ask.op });
    // Written before the token leaves: who asked, which product, which operation; never content. No actor, because
    // nobody at a screen did it; the entry names the person it was read as.
    if (unattended) {
      await writeAudit(db, {
        actorIdentityId: null,
        action: STANDING_READ_ACTIONS.used,
        entityType: "identity",
        entityId: identityId,
        after: { identityId, app: ask.app, requester, op: ask.op },
      });
    }
    return { ok: true, token };
  };
}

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
