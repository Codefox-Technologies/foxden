import { createHmac, randomBytes } from "node:crypto";
import { and, eq, gt, isNotNull, isNull } from "drizzle-orm";
import { hmacSigner, signOAuthState, verifyOAuthState } from "@codefox/shared/integrations/oauth.ts";
import type { Refused } from "@/lib/access/manage";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import { env } from "@/lib/config/env";
import type { Db, DbOrTx } from "@/lib/db/client";
import { adConnectStates, type AdAccountPlatform, type AdConnectionPlatform } from "@/lib/db/schema";
import { allSecrets, openBox, sealBox } from "@/lib/links/secrets";
import { zernioKey } from "./apps";
import { adapterFor } from "./platforms";
import { LIMITS } from "./platforms/limits";
import { exchange, PRACTICE_CODE, practiceOn } from "./platforms/practice";
import { isAdPlatformError, type RemoteAccount } from "./platforms/types";
import { ACCOUNT_REFUSE, NOT_YET } from "./words";

/**
 * Connecting an ad account (DESIGN 8): where a sign-in starts (`POST /api/ads/connect/<platform>`), where it comes
 * back (`/api/ads/callback/<platform>`), and the choice of accounts (`/ads?choose=1`).
 *
 * The state is signed with a key of its own (HMAC over `APP_SECRET`, label `growth/ads-oauth-state`), names the person
 * who started it and the platform, lives 10 minutes, rides with a nonce in an HttpOnly cookie scoped to the callback,
 * and is single use: its row (`ad_connect_states`) is marked used by the one callback that consumes it, so a replayed
 * or another person's callback is refused. Connecting is a person who can manage Growth's, never an agent's. The
 * sign-in's credentials go to the chooser sealed to that person in a cookie for 10 minutes; nothing renders them.
 *
 * Google Ads, Meta, LinkedIn and Microsoft Advertising are reached through Zernio (ZERNIO-STEPS 2): the company links
 * its ad accounts at Zernio's own connect pages, so there is no consent page here; the start goes straight to Growth's
 * own callback for Zernio with the same single-use state, and the chooser offers the accounts the key reaches on the
 * platform the person picked. The connection then holds the key, sealed.
 */

const STATE_LABEL = "growth/ads-oauth-state";
export const STATE_TTL_MS = 10 * 60_000;
/** The cookie that carries a sign-in's nonce, for the callback alone. */
export const NONCE_COOKIE = "growth_ads_signin";
export const CALLBACK_PATH = "/api/ads/callback/";
/** The cookie that holds a sign-in's grant for the chooser, sealed to the person, 10 minutes. */
export const GRANT_COOKIE = "growth_ads_grant";
const GRANT_SALT = "growth/ads-grant/v1";
/** The cookie that carries a sign-in's one-line refusal back to Ad accounts for a minute (never a link's own words). */
export const SAID_COOKIE = "growth_ads_said";
export const saidCookie = (sentence: string): string => `${SAID_COOKIE}=${encodeURIComponent(sentence.slice(0, 300))}; Path=/ads; Max-Age=60; HttpOnly; SameSite=Lax`;

const signerFor = (secret: string) => hmacSigner(createHmac("sha256", secret).update(STATE_LABEL).digest("hex"));
export const callbackUrl = (platform: string): string => `${env().BASE_URL}${CALLBACK_PATH}${platform}`;

interface StateClaims {
  /** Who started it. */
  u: string;
  /** Which platform. */
  p: AdConnectionPlatform;
  /** The nonce the cookie must carry, and the state row's key. */
  n: string;
  /** Through Zernio: the platform whose accounts the chooser offers. */
  o?: AdAccountPlatform;
}

function readState(state: string | null | undefined): StateClaims | null {
  for (const secret of allSecrets()) {
    const claims = verifyOAuthState(state, signerFor(secret), STATE_TTL_MS);
    if (claims) return claims as unknown as StateClaims;
  }
  return null;
}

/** Why `by` may not connect an ad account, or null. */
export const connectRefusal = (by: Pick<User, "kind" | "role">): string | null => (by.kind === "agent" || !canManage(by) ? ACCOUNT_REFUSE.connect : null);

/** The four platforms, each reached through Zernio's key (ZERNIO-STEPS 2). */
const THROUGH_ZERNIO: readonly AdAccountPlatform[] = ["google", "meta", "linkedin", "microsoft"];
const throughZernio = (p: AdConnectionPlatform): p is AdAccountPlatform => (THROUGH_ZERNIO as readonly string[]).includes(p);

/** Why this server cannot connect a platform now, or null when it can. */
export async function cannotConnect(dbx: DbOrTx, platform: AdConnectionPlatform): Promise<string | null> {
  if (platform === "practice") return practiceOn() ? null : NOT_YET.practiceOff;
  if (platform === "zernio" || throughZernio(platform)) return (await zernioKey(dbx)) ? null : NOT_YET.zernio(throughZernio(platform) ? LIMITS[platform].label : "Every ad platform");
  return ACCOUNT_REFUSE.notBuilt;
}

export interface Started {
  url: string;
  /** The nonce, for the callback's cookie. */
  cookie: string;
}

/**
 * Starts connecting. No platform has a consent page here: the company linked its accounts at Zernio, and
 * the practice platform (only while `PAID_FAKE_DIR` is set) asks nothing. The browser goes straight to Growth's own
 * callback with a single-use state only this person can finish, naming the platform whose accounts to offer.
 */
export async function startConnect(db: Db, by: User, platform: AdConnectionPlatform, now: Date = new Date()): Promise<Refused | Started> {
  const refused = connectRefusal(by) ?? (await cannotConnect(db, platform));
  if (refused) return { error: refused };
  const nonce = randomBytes(16).toString("base64url");
  const p: AdConnectionPlatform = platform === "practice" ? "practice" : "zernio";
  await db.insert(adConnectStates).values({ nonce, userId: by.id, platform: p, createdAt: now });
  const state = signOAuthState({ u: by.id, p, ...(throughZernio(platform) ? { o: platform } : {}) } as Record<string, unknown>, signerFor(allSecrets()[0]!), nonce);
  return { url: `${callbackUrl(p)}?state=${encodeURIComponent(state)}${p === "practice" ? `&code=${PRACTICE_CODE}` : ""}`, cookie: nonce };
}

/** What the chooser offers: the sign-in's accounts, sealed to the person who signed in. */
export interface Grant {
  u: string;
  p: AdConnectionPlatform;
  exp: number;
  label: string;
  creds: Record<string, unknown>;
  accounts: RemoteAccount[];
}

export const sealGrant = (g: Grant): string => sealBox(JSON.stringify(g), { salt: GRANT_SALT, aad: g.u });

/**
 * The grant the chooser reads: kept sealed on its connect state's row, found by the nonce the cookie carries, for the
 * person who signed in, while it lives.
 */
export async function openGrant(dbx: DbOrTx, nonce: string | null | undefined, userId: string, now: Date = new Date()): Promise<Grant | null> {
  if (!nonce) return null;
  const [row] = await dbx
    .select({ box: adConnectStates.grantBox })
    .from(adConnectStates)
    .where(and(eq(adConnectStates.nonce, decodeURIComponent(nonce)), eq(adConnectStates.userId, userId), isNotNull(adConnectStates.grantBox)))
    .limit(1);
  const opened = row?.box ? openBox(row.box, { salt: GRANT_SALT, aad: userId }) : null;
  if (!opened) return null;
  try {
    const g = JSON.parse(opened) as Grant;
    return g.u === userId && g.exp > now.getTime() ? g : null;
  } catch {
    return null;
  }
}

/** The grant used (or abandoned): taken off its row. */
export async function dropGrant(dbx: DbOrTx, nonce: string | null | undefined): Promise<void> {
  if (nonce) await dbx.update(adConnectStates).set({ grantBox: null }).where(eq(adConnectStates.nonce, decodeURIComponent(nonce)));
}

/**
 * Finishes a sign-in: the state checked against the person and the cookie, consumed once, the code exchanged for the
 * sign-in's credentials, and the accounts it reaches kept for the chooser as a sealed grant on the state's row (its
 * cookie carries the nonce).
 */
export async function finishConnect(db: Db, by: User, platform: AdConnectionPlatform, input: { state: string | null; code: string | null; cookie: string | null }, now: Date = new Date()): Promise<Refused | { grant: string }> {
  const claims = readState(input.state);
  if (!claims || claims.p !== platform || claims.u !== by.id || !input.cookie || input.cookie !== claims.n) return { error: ACCOUNT_REFUSE.signInLost };
  const refused = connectRefusal(by) ?? (await cannotConnect(db, platform));
  if (refused) return { error: refused };
  const [used] = await db
    .update(adConnectStates)
    .set({ usedAt: now })
    .where(and(eq(adConnectStates.nonce, claims.n), eq(adConnectStates.userId, by.id), eq(adConnectStates.platform, platform), isNull(adConnectStates.usedAt), gt(adConnectStates.createdAt, new Date(now.getTime() - STATE_TTL_MS))))
    .returning({ nonce: adConnectStates.nonce });
  if (!used) return { error: ACCOUNT_REFUSE.signInLost };
  try {
    // Zernio: the company's key (set on Settings, Ad platforms), and only the chosen platform's accounts it reaches.
    const key = platform === "zernio" ? await zernioKey(db) : null;
    if (platform === "zernio" && !key) return { error: NOT_YET.zernio("Every ad platform") };
    const { creds, label } = key ? { creds: { key }, label: "Zernio" } : exchange(input.code, now);
    const reached = await adapterFor(platform)!.listAccounts({ id: "grant", platform, creds });
    const accounts = claims.o ? reached.filter((a) => a.platform === claims.o) : reached;
    const box = sealGrant({ u: by.id, p: platform, exp: now.getTime() + STATE_TTL_MS, label: `${label} (${by.email})`, creds, accounts });
    await db.update(adConnectStates).set({ grantBox: box }).where(eq(adConnectStates.nonce, claims.n));
    // The chooser's cookie carries the nonce only; the grant stays here.
    return { grant: claims.n };
  } catch (err) {
    if (isAdPlatformError(err)) return { error: err.detail };
    throw err;
  }
}
