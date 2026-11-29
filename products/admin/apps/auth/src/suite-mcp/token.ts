import type { AppId } from "@codefox/shared/contracts/events.ts";
import { SUITE_MCP_TOKEN_MAX_SECONDS, SUITE_MCP_TOKEN_TYP } from "@codefox/shared/mcp/suite-token.ts";
import { newId } from "@/common/ids";
import { env } from "@/config/env";
import type { Db } from "@/db/client";
import { grantsForIdentity } from "@/modules/grants/service";
import { activeSigningKey, ensureKeyring, type ActiveSigningKey } from "@/modules/keys/service";
import { assertIssuanceFloor, resolveAppUserId, signClaims, type AssertionClaims } from "@/modules/oidc/issuance";

/**
 * Mint the per-call tokens the gateway presents to a product's `/api/mcp`.
 *
 * The sign-in assertion's twin (`@codefox/shared/mcp/suite-token.ts`): the
 * same issuance floor (`assertIssuanceFloor` — active identity, active org,
 * live grant, home-org-only apps), the same claims, the same signer and
 * Ed25519 keys behind `/.well-known/jwks.json` — with `typ: foxden-mcp+jwt`,
 * a 60-second life and a fresh `jti`, so it is never a sign-in assertion and a
 * sign-in assertion is never it. One per upstream request; nothing stores it.
 *
 * **One minter per gateway request.** What a token says about the person (the
 * floor, their id in the product, their grants) and the key that signs it are
 * read once per request and product, then every mint signs fresh claims with
 * its own `jti` and `iat`. A `foxden_batch` of 25 calls to one product was 25
 * keyring transactions and 100 reads before this; now it is one of each. The
 * scope is the request, never longer, so a grant revoked in the console still
 * stops the very next request, as `resolveReach` promises.
 *
 * `not_linked` refuses a token with no `app_user_id`: every product resolves
 * the caller strictly by it, so a token without one could only ever be
 * refused downstream — better to say why here.
 */
export type SuiteTokenMint = { ok: true; token: string } | { ok: false; reason: string };

type Subject =
  | { ok: true; floor: { role: string; email: string; name: string | null; orgId: string }; appUserId: string }
  | { ok: false; reason: string };

async function resolveSubject(db: Db, identityId: string, app: AppId): Promise<Subject> {
  const floor = await assertIssuanceFloor(db, identityId, app);
  if (!floor.ok) return { ok: false, reason: floor.code };
  const appUserId = await resolveAppUserId(db, identityId, app);
  if (!appUserId) return { ok: false, reason: "not_linked" };
  return { ok: true, floor, appUserId };
}

export function createSuiteMinter(
  db: Db,
  identityId: string,
  now: () => Date = () => new Date(),
): (app: AppId) => Promise<SuiteTokenMint> {
  const subjects = new Map<AppId, Promise<Subject>>();
  let grants: Promise<Array<{ app: string; role: string }>> | null = null;
  let key: Promise<ActiveSigningKey> | null = null;
  return async (app) => {
    let subject = subjects.get(app);
    if (!subject) {
      subject = resolveSubject(db, identityId, app);
      subjects.set(app, subject);
    }
    const s = await subject;
    if (!s.ok) return { ok: false, reason: s.reason };
    grants ??= grantsForIdentity(db, identityId).then((gs) => gs.map((g) => ({ app: g.app, role: g.role })));
    key ??= ensureKeyring(db).then(() => activeSigningKey(db));
    const [g, k] = await Promise.all([grants, key]);
    const claims = suiteTokenClaims({ identityId, app, now: now(), floor: s.floor, appUserId: s.appUserId, grants: g });
    return { ok: true, token: await signClaims(k, env().APP_ORIGIN.replace(/\/+$/, ""), claims, SUITE_MCP_TOKEN_TYP) };
  };
}

/** The claims, pure — exported so the tests can sign them with a local key. */
export function suiteTokenClaims(input: {
  identityId: string;
  app: AppId;
  now: Date;
  floor: { role: string; email: string; name: string | null; orgId: string };
  appUserId: string;
  grants: Array<{ app: string; role: string }>;
}): AssertionClaims {
  const iat = Math.floor(input.now.getTime() / 1000);
  return {
    aud: input.app,
    sub: input.identityId,
    jti: newId("smt"),
    iat,
    exp: iat + SUITE_MCP_TOKEN_MAX_SECONDS,
    email: input.floor.email,
    name: input.floor.name,
    orgId: input.floor.orgId,
    app_user_id: input.appUserId,
    app_role: input.floor.role,
    grants: input.grants,
  };
}
