import { createHash, type KeyObject } from "node:crypto";
import { SignJWT } from "jose";
import { and, eq, isNull } from "drizzle-orm";
import { isGrantable, type OrgKind } from "@codefox/shared/auth/grants.ts";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import { generateToken, hashToken, safeEqual } from "@/common/crypto";
import { newId } from "@/common/ids";
import { env } from "@/config/env";
import type { Db, DbOrTx } from "@/db/client";
import { appIdentities, authCodes, identities, orgs } from "@/db/schema";
import { activeSigningKey, ensureKeyring } from "@/modules/keys/service";
import { grantsForIdentity, hasLiveGrant } from "@/modules/grants/service";
import {
  AUTH_CODE_TTL_SECONDS,
  ASSERTION_TTL_SECONDS,
  type RefusalCode,
} from "./validation";

/**
 * The issuer's engine: the fail-closed floor, code minting, and code → assertion
 * redemption. Every rule here is the frozen assertion contract as code.
 *
 * The floor is evaluated on **both** `/api/authorize` (before a code is minted)
 * and `/api/token` (before the code becomes an assertion), from the database,
 * never from a session — an assertion is a proof that this person may use this
 * app *right now*, and "right now" is re-read at each step so a revocation
 * between the two is honoured.
 */

/** EdDSA and "JWT", frozen by the contract. Pinned, never negotiated. */
const ASSERTION_ALG = "EdDSA" as const;
const ASSERTION_TYP = "JWT" as const;

interface FloorOk {
  ok: true;
  role: string;
  email: string;
  name: string | null;
  orgId: string;
}
type FloorResult = FloorOk | { ok: false; code: RefusalCode };

/**
 * May this identity be issued an assertion for `app` this instant?
 *
 * The order is the contract's, largest blast radius first: a suspended identity
 * or org is refused before the grant is even read, and `cross_org_app` is
 * checked **after** the grant so a grant row that should not exist (written by a
 * bug, the importer, or manual SQL) is still refused at use — the CRM has no
 * tenancy columns, so a `fennec` grant to a client-org identity is total access
 * to Codefox's own data.
 */
export async function assertIssuanceFloor(
  db: DbOrTx,
  identityId: string,
  app: AppId,
): Promise<FloorResult> {
  const rows = await db
    .select({
      email: identities.email,
      name: identities.name,
      status: identities.status,
      orgId: identities.orgId,
      orgKind: orgs.kind,
      orgStatus: orgs.status,
    })
    .from(identities)
    .innerJoin(orgs, eq(identities.orgId, orgs.id))
    .where(eq(identities.id, identityId))
    .limit(1);

  const row = rows[0];
  // No identity is not a distinct public code — it collapses to no_grant, which
  // is what an attacker probing identity ids should be told either way.
  if (!row) return { ok: false, code: "no_grant" };
  if (row.status !== "active") return { ok: false, code: "identity_suspended" };
  if (row.orgStatus !== "active") return { ok: false, code: "org_suspended" };

  const grant = await hasLiveGrant(db, identityId, app);
  if (!grant) return { ok: false, code: "no_grant" };
  if (!isGrantable(app, row.orgKind as OrgKind)) return { ok: false, code: "cross_org_app" };

  return { ok: true, role: grant.role, email: row.email, name: row.name, orgId: row.orgId };
}

export interface MintCodeInput {
  clientId: string;
  app: AppId;
  identityId: string;
  redirectUri: string;
  codeChallenge: string;
  /** The browser that asked (its suite id), so a sign-out in that browser reaches this product too. */
  sid?: string | null;
  /** When the person last actually signed in to Admin, the assertion's `auth_time` (amendment S4). */
  authTime?: Date | null;
}

/**
 * Mint a 60-second, single-use authorization code bound to
 * `(code_challenge, client_id, identity, app, redirect_uri)`.
 *
 * Only `hashToken(code, 'code')` is stored — the raw code travels in a redirect
 * URL (browser history, `Referer`, proxy logs), so the database must hold
 * nothing a leaked log could be replayed against, and the `code` purpose key
 * means a database read alone cannot forge one either.
 */
export async function mintAuthCode(db: Db, input: MintCodeInput, now: Date = new Date()): Promise<string> {
  const code = generateToken(); // 32 bytes → 43 base64url chars, matches the wire regex
  await db.insert(authCodes).values({
    id: newId("cod"),
    codeHash: hashToken(code, "code"),
    clientId: input.clientId,
    app: input.app,
    identityId: input.identityId,
    redirectUri: input.redirectUri,
    codeChallenge: input.codeChallenge,
    codeChallengeMethod: "S256",
    expiresAt: new Date(now.getTime() + AUTH_CODE_TTL_SECONDS * 1000),
    sid: input.sid ?? null,
    authTime: input.authTime ?? null,
  });
  return code;
}

/** `BASE64URL(SHA256(ASCII(verifier)))` — the S256 transform, computed the one
 *  way the contract permits. */
function s256(verifier: string): string {
  return createHash("sha256").update(verifier, "ascii").digest("base64url");
}

export interface RedeemInput {
  code: string;
  codeVerifier: string;
  clientId: string;
  /** Optional `audience` from the request; refused if it is not the client's app. */
  audience?: AppId;
}

export type RedeemResult =
  | { ok: true; assertion: string; expiresIn: number }
  | { ok: false; code: RefusalCode };

/**
 * Redeem a code for an assertion (the server-to-server half of `/api/token`).
 *
 * The order is the security: verify the verifier *before* burning (a wrong
 * verifier must not consume the legit client's code — that would be a
 * one-request DoS on every login), burn atomically, then re-check the floor and
 * sign. A **replay** — a code already consumed — is not merely refused: it
 * revokes the assertion the code originally produced, because an observed replay
 * means the code leaked.
 */
export async function redeemCode(db: Db, input: RedeemInput, now: Date = new Date()): Promise<RedeemResult> {
  const rows = await db
    .select()
    .from(authCodes)
    .where(eq(authCodes.codeHash, hashToken(input.code, "code")))
    .limit(1);

  const row = rows[0];
  if (!row) return { ok: false, code: "code_unknown" };
  // A code presented by a client other than the one it was issued to is not
  // this client's code. Reported as unknown, not as a distinct leak of "exists
  // but not yours".
  if (row.clientId !== input.clientId) return { ok: false, code: "code_unknown" };
  if (input.audience && input.audience !== row.app) return { ok: false, code: "aud_mismatch" };

  // Replay: the code was already consumed. Withdraw the assertion it produced,
  // in the same statement that refuses the replay.
  if (row.consumedAt) {
    if (row.assertionJti && !row.assertionRevokedAt) {
      await db
        .update(authCodes)
        .set({ assertionRevokedAt: now })
        .where(eq(authCodes.id, row.id));
    }
    return { ok: false, code: "code_replayed" };
  }

  if (row.expiresAt <= now) return { ok: false, code: "code_expired" };

  // PKCE, before the burn. Constant-time — both sides are 43-char base64url.
  if (!safeEqual(s256(input.codeVerifier), row.codeChallenge)) {
    return { ok: false, code: "pkce_verifier_mismatch" };
  }

  // Burn atomically: only the update that flips a NULL consumed_at wins. A
  // concurrent second redemption updates zero rows and is treated as the replay
  // it is.
  const burned = await db
    .update(authCodes)
    .set({ consumedAt: now })
    .where(and(eq(authCodes.id, row.id), isNull(authCodes.consumedAt)))
    .returning({ id: authCodes.id });
  if (burned.length === 0) return { ok: false, code: "code_replayed" };

  // Re-check the floor at token time — a grant revoked in the 60s since the
  // code was minted must deny here, from the database.
  const floor = await assertIssuanceFloor(db, row.identityId, row.app);
  if (!floor.ok) return { ok: false, code: floor.code };

  const jti = newId("asr");
  const iat = Math.floor(now.getTime() / 1000);
  const exp = iat + ASSERTION_TTL_SECONDS;

  const appUserId = await resolveAppUserId(db, row.identityId, row.app);
  const grants = (await grantsForIdentity(db, row.identityId)).map((g) => ({ app: g.app, role: g.role }));

  const assertion = await signAssertion(db, {
    aud: row.app,
    sub: row.identityId,
    jti,
    iat,
    exp,
    email: floor.email,
    name: floor.name,
    orgId: floor.orgId,
    app_user_id: appUserId,
    app_role: floor.role,
    grants,
    ...(row.sid ? { sid: row.sid } : {}),
    ...(row.authTime ? { auth_time: Math.floor(row.authTime.getTime() / 1000) } : {}),
  });

  // Record the jti (UNIQUE — the issuer can never emit it twice) and the expiry
  // on the code, so a later replay has an assertion to revoke.
  await db
    .update(authCodes)
    .set({ assertionJti: jti, assertionExpiresAt: new Date(exp * 1000) })
    .where(eq(authCodes.id, row.id));

  return { ok: true, assertion, expiresIn: ASSERTION_TTL_SECONDS };
}

export async function resolveAppUserId(db: DbOrTx, identityId: string, app: AppId): Promise<string | null> {
  const rows = await db
    .select({ externalUserId: appIdentities.externalUserId })
    .from(appIdentities)
    .where(and(eq(appIdentities.identityId, identityId), eq(appIdentities.app, app)))
    .limit(1);
  return rows[0]?.externalUserId ?? null;
}

/**
 * {@link resolveAppUserId}'s inverse: the identity a product's own user id is
 * linked to, or null. Read strictly by `(app, external_user_id)`, which is
 * unique (`app_identities_app_external_uq`), never by an address.
 */
export async function identityForAppUser(db: DbOrTx, app: AppId, externalUserId: string): Promise<string | null> {
  const rows = await db
    .select({ identityId: appIdentities.identityId })
    .from(appIdentities)
    .where(and(eq(appIdentities.app, app), eq(appIdentities.externalUserId, externalUserId)))
    .limit(1);
  return rows[0]?.identityId ?? null;
}

export interface AssertionClaims {
  aud: AppId;
  sub: string;
  jti: string;
  iat: number;
  exp: number;
  email: string;
  name: string | null;
  orgId: string;
  app_user_id: string | null;
  app_role: string;
  grants: Array<{ app: string; role: string }>;
  /**
   * The suite session this sign-in belongs to (OpenID Connect `sid`): the product keeps it on the session it
   * mints, and a sign-out anywhere names it in the logout token (`modules/oidc/logout.ts`). Absent on a token
   * that is not a sign-in.
   */
  sid?: string;
  /**
   * When the person last actually signed in to Admin, in seconds (OpenID Connect `auth_time`), so a product can
   * accept a step-up only after a fresh sign-in (amendment S4). Absent when unknown: never guessed.
   */
  auth_time?: number;
}

/**
 * Sign the compact JWS with the active Ed25519 key. `iss` is the service origin
 * verbatim (`APP_ORIGIN`), which is the exact string a verifier's `iss` check
 * compares against. The keyring is ensured first so a first-ever issuance on a
 * fresh database mints the key rather than throwing on an empty ring.
 *
 * `typ` is the token class. Sign-in assertions are `JWT`; the suite MCP
 * gateway's per-call token passes `foxden-mcp+jwt` — same keys, same issuer,
 * a header each verifier pins, so neither is ever accepted as the other.
 */
export async function signAssertion(
  db: Db,
  claims: AssertionClaims,
  typ: string = ASSERTION_TYP,
): Promise<string> {
  await ensureKeyring(db);
  const key = await activeSigningKey(db);
  return signClaims(key, env().APP_ORIGIN.replace(/\/+$/, ""), claims, typ);
}

/**
 * The signing itself, pure: key in, compact JWS out. {@link signAssertion} is the db half.
 *
 * `extra` carries a token class's own claims (the reader-bound token's `azp`
 * and `op`); it is written first, so it can never replace a person claim.
 */
export async function signClaims(
  key: { kid: string; privateKey: KeyObject | CryptoKey },
  issuer: string,
  claims: AssertionClaims,
  typ: string = ASSERTION_TYP,
  extra: Record<string, string> = {},
): Promise<string> {
  return new SignJWT({
    ...extra,
    email: claims.email,
    name: claims.name,
    orgId: claims.orgId,
    app_user_id: claims.app_user_id,
    app_role: claims.app_role,
    grants: claims.grants,
    ...(claims.sid ? { sid: claims.sid } : {}),
    ...(claims.auth_time !== undefined ? { auth_time: claims.auth_time } : {}),
  })
    .setProtectedHeader({ alg: ASSERTION_ALG, kid: key.kid, typ })
    .setIssuer(issuer)
    .setAudience(claims.aud)
    .setSubject(claims.sub)
    .setJti(claims.jti)
    .setIssuedAt(claims.iat)
    .setExpirationTime(claims.exp)
    .sign(key.privateKey);
}
