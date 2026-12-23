import type { AppId } from "@codefox/shared/contracts/events.ts";
import { SUITE_MCP_TOKEN_MAX_SECONDS, SUITE_MCP_TOKEN_TYP } from "@codefox/shared/mcp/suite-token.ts";
import { newId } from "@/common/ids";
import { env } from "@/config/env";
import type { Db } from "@/db/client";
import { grantsForIdentity } from "@/modules/grants/service";
import { activeSigningKey, ensureKeyring, type ActiveSigningKey } from "@/modules/keys/service";
import { assertIssuanceFloor, resolveAppUserId, signClaims, type AssertionClaims } from "@/modules/oidc/issuance";

/**
 * The per-call token for a product's `/api/suite/tools`: the sign-in's issuance floor, claims, signer and
 * keys, with `typ: foxden-mcp+jwt`, a 60-second life and a fresh `jti`, so neither token is ever accepted as
 * the other. One per upstream request; nothing stores it.
 * **One minter per gateway request.** The floor and the key are read once per request and product, never kept
 * longer, so a revoked grant stops the very next request.
 * `not_linked` refuses a token with no `app_user_id`: every product resolves the caller strictly by it.
 */
type SuiteTokenMint = { ok: true; token: string } | { ok: false; reason: string };

/**
 * Nobody is behind a scheduled run's call, so Admin's presence check takes it as unattended and the person's
 * standing grant decides. Read back only by Admin.
 */
export const SCHEDULED_RUN_CLAIM = { run: "scheduled" } as const;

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
  opts: { scheduled?: boolean } = {},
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
    const claims = suiteTokenClaims({ identityId, app, now: new Date(), floor: s.floor, appUserId: s.appUserId, grants: g });
    return { ok: true, token: await signClaims(k, env().APP_ORIGIN.replace(/\/+$/, ""), claims, SUITE_MCP_TOKEN_TYP, opts.scheduled ? SCHEDULED_RUN_CLAIM : {}) };
  };
}

function suiteTokenClaims(input: {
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
