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
 * The floor is checked on **both** `/api/authorize` and `/api/token`, from the database, never from a session,
 * so a revocation between the two is honoured.
 */

/** Pinned, never negotiated. */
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
 * Largest blast radius first: a suspended identity or org is refused before the grant is read. `cross_org_app`
 * is checked **after** the grant, so a grant row that should not exist is still refused at use: the CRM has no
 * tenancy columns.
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
  // No identity collapses to no_grant, so somebody probing identity ids learns nothing.
  if (!row) return { ok: false, code: "no_grant" };
  if (row.status !== "active") return { ok: false, code: "identity_suspended" };
  if (row.orgStatus !== "active") return { ok: false, code: "org_suspended" };

  const grant = await hasLiveGrant(db, identityId, app);
  if (!grant) return { ok: false, code: "no_grant" };
  if (!isGrantable(app, row.orgKind as OrgKind)) return { ok: false, code: "cross_org_app" };

  return { ok: true, role: grant.role, email: row.email, name: row.name, orgId: row.orgId };
}

interface MintCodeInput {
  clientId: string;
  app: AppId;
  identityId: string;
  redirectUri: string;
  codeChallenge: string;
  /** So a sign-out in that browser reaches this product too. */
  sid?: string | null;
  authTime?: Date | null;
}

/**
 * 60 seconds, single-use, bound to `(code_challenge, client_id, identity, app, redirect_uri)`. Only
 * `hashToken(code, 'code')` is stored: the raw code travels in a redirect URL, and a keyed hash means a
 * database read cannot forge one.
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

function s256(verifier: string): string {
  return createHash("sha256").update(verifier, "ascii").digest("base64url");
}

interface RedeemInput {
  code: string;
  codeVerifier: string;
  clientId: string;
  /** Refused if it is not the client's app. */
  audience?: AppId;
  /** Refused unless it is the one the code was issued for. */
  redirectUri?: string;
}

export type RedeemResult =
  | { ok: true; assertion: string; expiresIn: number }
  | { ok: false; code: RefusalCode };

/**
 * The order is the security: check the verifier *before* burning (or a wrong one would burn the real client's
 * code), burn atomically, then check the floor again and sign. A **replay** also revokes the assertion the
 * code produced, because it means the code leaked.
 */
export async function redeemCode(db: Db, input: RedeemInput, now: Date = new Date()): Promise<RedeemResult> {
  const rows = await db
    .select()
    .from(authCodes)
    .where(eq(authCodes.codeHash, hashToken(input.code, "code")))
    .limit(1);

  const row = rows[0];
  if (!row) return { ok: false, code: "code_unknown" };
  // A code issued to another client is reported as unknown, never as "exists but not yours".
  if (row.clientId !== input.clientId) return { ok: false, code: "code_unknown" };
  if (input.audience && input.audience !== row.app) return { ok: false, code: "aud_mismatch" };
  if (input.redirectUri !== undefined && input.redirectUri !== row.redirectUri) {
    return { ok: false, code: "redirect_uri_mismatch" };
  }

  // Withdraw the assertion it produced, in the statement that refuses the replay.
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

  // PKCE, before the burn, in constant time.
  if (!safeEqual(s256(input.codeVerifier), row.codeChallenge)) {
    return { ok: false, code: "pkce_verifier_mismatch" };
  }

  // Burn atomically: only the update that flips a NULL consumed_at wins, and a second redemption is treated as a
  // replay. The jti is written with the burn, so a replay that lands while the assertion is being signed finds
  // one to revoke.
  const jti = newId("asr");
  const iat = Math.floor(now.getTime() / 1000);
  const exp = iat + ASSERTION_TTL_SECONDS;
  const burned = await db
    .update(authCodes)
    .set({ consumedAt: now, assertionJti: jti, assertionExpiresAt: new Date(exp * 1000) })
    .where(and(eq(authCodes.id, row.id), isNull(authCodes.consumedAt)))
    .returning({ id: authCodes.id });
  if (burned.length === 0) {
    // The winner wrote its jti with the burn, so this replay withdraws that assertion too.
    await db
      .update(authCodes)
      .set({ assertionRevokedAt: now })
      .where(and(eq(authCodes.id, row.id), isNull(authCodes.assertionRevokedAt)));
    return { ok: false, code: "code_replayed" };
  }

  // Again, from the database: a grant revoked since the code was minted must deny here.
  const floor = await assertIssuanceFloor(db, row.identityId, row.app);
  if (!floor.ok) return { ok: false, code: floor.code };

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

/** Read strictly by `(app, external_user_id)`, which is unique, never by an address. */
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
   * The suite session (OpenID Connect `sid`): the product keeps it, and a sign-out anywhere names it
   * (`modules/oidc/logout.ts`). Absent on a token that is not a sign-in.
   */
  sid?: string;
  /**
   * In seconds: when the person last actually signed in to Admin, so a product can demand a fresh sign-in.
   * Absent when unknown: never guessed.
   */
  auth_time?: number;
}

/**
 * `iss` is `APP_ORIGIN` verbatim, the exact string a verifier compares. The keyring is ensured first, so a
 * first issuance on a fresh database works.
 * `typ` is the token class: `JWT` for sign-in, `foxden-mcp+jwt` for the gateway's per-call token. Same keys,
 * but each verifier pins the header, so neither is ever accepted as the other.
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

/** `extra` is written first, so it can never replace a person claim. */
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
