import { SignJWT } from "jose";
import { and, desc, eq, isNotNull, isNull } from "drizzle-orm";
import {
  ASSERTION_ALG,
  BACKCHANNEL_LOGOUT_EVENT,
  BACKCHANNEL_LOGOUT_PATH,
  CODEFOX_CALLBACK_PATH,
  LOGOUT_TOKEN_MAX_LIFETIME_SECONDS,
  LOGOUT_TOKEN_TYP,
} from "@codefox/shared/assertions/types.ts";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import { newId } from "@/common/ids";
import { env } from "@/config/env";
import type { Db, DbOrTx } from "@/db/client";
import { authCodes } from "@/db/schema";
import { activeSigningKey, ensureKeyring } from "@/modules/keys/service";

/**
 * Suite sign-out (product owner: "when I sign out of one product, they should all sign out").
 *
 * A browser carries a random, long-lived `codefox_browser` cookie here; its keyed digest is the browser's suite
 * id, `sid`, written on every code that browser asks for and carried in every assertion, so each product keeps
 * it on the session it mints. It is the browser, not Admin's 12-hour session, because a product session lives
 * 30 days: signing out today must reach what was signed in yesterday. Ending a `sid` reads every product its
 * codes reached, burns any code not yet redeemed (a sign-in half way through must not land after the sign-out),
 * and POSTs each product an OpenID Connect Back-Channel Logout token naming the `sid`. The product deletes the
 * sessions carrying it. The browser then gets a new `codefox_browser`, so nothing signed in afterwards shares it.
 *
 * Invariant 1 holds: nothing here is on a product's request path. Admin calls the products, once, at the
 * moment of sign-out; a product that cannot be reached keeps its session until that session expires, and
 * the miss is logged. Sign-out itself never waits longer than {@link BACKCHANNEL_TIMEOUT_MS}.
 */

/** How long one product gets to answer. All are asked at once, so this is the most a sign-out waits. */
export const BACKCHANNEL_TIMEOUT_MS = 3_000;

export interface SidReach {
  app: AppId;
  /** The product's back-channel address, beside the callback it registered. */
  url: string;
  /** Who signed in there: the token's `sub`. */
  identityId: string;
}

/**
 * The address a product hears a sign-out on, from the redirect URI its code was issued for: the callback's
 * sibling. A redirect URI that does not end in the estate callback path has no known back channel (null).
 */
export function backchannelUrlFor(redirectUri: string): string | null {
  let url: URL;
  try {
    url = new URL(redirectUri);
  } catch {
    return null;
  }
  if (!url.pathname.endsWith(CODEFOX_CALLBACK_PATH)) return null;
  url.pathname = url.pathname.slice(0, -CODEFOX_CALLBACK_PATH.length) + BACKCHANNEL_LOGOUT_PATH;
  url.search = "";
  url.hash = "";
  return url.toString();
}

/**
 * Every product address this browser signed into (a code it redeemed), once each. Once per address, not per
 * app: two clients for one app at two origins are two places holding a session.
 */
export async function sidReach(db: DbOrTx, sid: string): Promise<SidReach[]> {
  const rows = await db
    .selectDistinct({ app: authCodes.app, redirectUri: authCodes.redirectUri, identityId: authCodes.identityId })
    .from(authCodes)
    .where(and(eq(authCodes.sid, sid), isNotNull(authCodes.assertionJti)));
  const byUrl = new Map<string, SidReach>();
  for (const row of rows) {
    const url = backchannelUrlFor(row.redirectUri);
    if (url && !byUrl.has(url)) byUrl.set(url, { app: row.app, url, identityId: row.identityId });
  }
  return [...byUrl.values()];
}

/** The person a `sid` last signed in, or null for a `sid` this Admin never issued a code for. */
export async function identityForSid(db: DbOrTx, sid: string): Promise<string | null> {
  if (!sid) return null;
  const [row] = await db
    .select({ identityId: authCodes.identityId })
    .from(authCodes)
    .where(eq(authCodes.sid, sid))
    .orderBy(desc(authCodes.createdAt))
    .limit(1);
  return row?.identityId ?? null;
}

/** A logout token for one product: Back-Channel Logout 1.0 section 2.4, signed with the assertion keys. */
export async function signLogoutToken(
  db: Db,
  input: { app: AppId; sub: string; sid: string },
  now: Date = new Date(),
): Promise<string> {
  await ensureKeyring(db);
  const key = await activeSigningKey(db);
  const iat = Math.floor(now.getTime() / 1000);
  return new SignJWT({ sid: input.sid, events: { [BACKCHANNEL_LOGOUT_EVENT]: {} } })
    .setProtectedHeader({ alg: ASSERTION_ALG, kid: key.kid, typ: LOGOUT_TOKEN_TYP })
    .setIssuer(env().APP_ORIGIN.replace(/\/+$/, ""))
    .setAudience(input.app)
    .setSubject(input.sub)
    .setJti(newId("lgt"))
    .setIssuedAt(iat)
    .setExpirationTime(iat + LOGOUT_TOKEN_MAX_LIFETIME_SECONDS)
    .sign(key.privateKey);
}

export type ProductLogout = { app: AppId; ok: true } | { app: AppId; ok: false; reason: string };

export interface SignOutDeps {
  fetchImpl?: typeof fetch;
  now?: () => Date;
}

/**
 * Sign one browser (`sid`) out of every product it reached. Burns its unredeemed codes first, so a sign-in
 * caught half way cannot land after this; then asks every product at once and returns how each answered.
 * Never throws for a product: a failed delivery is a value and a log line.
 */
export async function signOutSid(db: Db, sid: string, deps: SignOutDeps = {}): Promise<ProductLogout[]> {
  if (!sid) return [];
  const fetchImpl = deps.fetchImpl ?? fetch;
  const now = deps.now ?? (() => new Date());
  await db
    .update(authCodes)
    .set({ consumedAt: now() })
    .where(and(eq(authCodes.sid, sid), isNull(authCodes.consumedAt)));
  const reach = await sidReach(db, sid);
  return Promise.all(
    reach.map(async ({ app, url, identityId }): Promise<ProductLogout> => {
      try {
        const token = await signLogoutToken(db, { app, sub: identityId, sid }, now());
        const res = await fetchImpl(url, {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded", "cache-control": "no-store" },
          body: new URLSearchParams({ logout_token: token }).toString(),
          redirect: "manual",
          signal: AbortSignal.timeout(BACKCHANNEL_TIMEOUT_MS),
        });
        if (res.ok) return { app, ok: true };
        // 404: a product from before the back channel. It keeps its own session until that expires.
        console.warn(`[suite-signout] app=${app} status=${res.status}`);
        return { app, ok: false, reason: `status_${res.status}` };
      } catch {
        // Never the error object: it carries the URL, and nothing here is worth more than the fact.
        console.warn(`[suite-signout] app=${app} unreachable`);
        return { app, ok: false, reason: "unreachable" };
      }
    }),
  );
}

/**
 * Where a product may ask to be sent back after a suite sign-out (RP-Initiated Logout's
 * `post_logout_redirect_uri`): an absolute URL on the origin of one of the client's registered redirect
 * URIs, and nothing else. Checked before anything else is done, and a refusal is answered here, never by
 * redirecting, so the sign-out address is not an open redirect.
 */
export function isAllowedPostLogoutUri(uri: string, redirectUris: readonly string[]): boolean {
  let target: URL;
  try {
    target = new URL(uri);
  } catch {
    return false;
  }
  if (target.username || target.password) return false;
  if (target.protocol !== "https:" && target.protocol !== "http:") return false;
  return redirectUris.some((registered) => {
    try {
      return new URL(registered).origin === target.origin;
    } catch {
      return false;
    }
  });
}

/**
 * The return address with its sign-out word set: `all` when every product in the browser was signed out,
 * `1` when only the product's own session is known to have ended (Admin had nothing it could end). The
 * product's page says which, so it never claims a sign-out that did not happen.
 */
export function withSignedOut(returnTo: string, word: "all" | "1" | null): string {
  const url = new URL(returnTo);
  if (word) url.searchParams.set("signed_out", word);
  else url.searchParams.delete("signed_out");
  return url.toString();
}
