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
import { endSuiteSession } from "@/modules/suite-read/presence";
import { activeSigningKey, ensureKeyring } from "@/modules/keys/service";

/**
 * A browser carries a random `codefox_browser` cookie; its keyed digest is the suite id, `sid`, carried in
 * every assertion. It names the browser, not Admin's 12-hour session, because a product session lives 30 days.
 * Ending a `sid` burns any code not yet redeemed (a sign-in half way through must not land after the
 * sign-out), then POSTs each product a Back-Channel Logout token. The browser then gets a new cookie, so
 * nothing signed in later shares it.
 * A product that cannot be reached keeps its session until it expires; the miss is logged.
 */

/** All are asked at once, so this is the most a sign-out waits. */
export const BACKCHANNEL_TIMEOUT_MS = 3_000;

interface SidReach {
  app: AppId;
  url: string;
  identityId: string;
}

/**
 * The callback's sibling. A redirect URI that does not end in the suite's callback path has no known back
 * channel (null).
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

/** Once per address, not per app: two clients for one app at two origins are two places holding a session. */
async function sidReach(db: DbOrTx, sid: string): Promise<SidReach[]> {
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

/** Null for a `sid` this Admin never issued a code for. */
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

async function signLogoutToken(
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

type ProductLogout = { app: AppId; ok: true } | { app: AppId; ok: false; reason: string };

interface SignOutDeps {
  fetchImpl?: typeof fetch;
  now?: () => Date;
}

/**
 * Burns unredeemed codes first, so a sign-in caught half way cannot land after this. Never throws for a
 * product: a failed delivery is a value and a log line.
 */
export async function signOutSid(db: Db, sid: string, deps: SignOutDeps = {}): Promise<ProductLogout[]> {
  if (!sid) return [];
  // A signed-out browser is no longer proof of its person: reads that name this sid as presence are refused from
  // now on (`modules/suite-read/presence.ts`).
  await endSuiteSession(db, sid);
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
        // Never the error object: it carries the URL.
        console.warn(`[suite-signout] app=${app} unreachable`);
        return { app, ok: false, reason: "unreachable" };
      }
    }),
  );
}

/**
 * An absolute URL on the origin of one of the client's registered redirect URIs, and nothing else. A refusal
 * is answered here, never by redirecting, so this is not an open redirect.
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
 * `all`: every product in the browser was signed out. `1`: only the product's own session is known to have
 * ended. The page never claims a sign-out that did not happen.
 */
export function withSignedOut(returnTo: string, word: "all" | "1" | null): string {
  const url = new URL(returnTo);
  if (word) url.searchParams.set("signed_out", word);
  else url.searchParams.delete("signed_out");
  return url.toString();
}
