import { clientIp as sharedClientIp } from "@codefox/shared/http/client-ip.ts";
import { cookies } from "next/headers";
import { SESSION_COOKIE_HORIZON_MS, sessionCookieOptions } from "@codefox/shared/auth/session-cookie.ts";
import { isSameOrigin as sharedSameOrigin } from "@codefox/shared/auth/same-origin.ts";
import type { Actor } from "@/lib/access/actor";
import { admittedByFeed } from "@/lib/access/feed";
import { env } from "@/lib/config/env";
import { actorFromSessionToken, SESSION_COOKIE } from "./session";

export { SESSION_COOKIE };

const attrs = () => sessionCookieOptions(env().BASE_URL.startsWith("https"));

/**
 * The one door every page, action and route handler takes, so the access feed is folded in here: under
 * `enforce` a person whose grant Admin revoked is signed out at their next request; under `shadow` (the
 * default) it is only logged.
 */
export async function currentActor(): Promise<Actor | null> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const actor = token ? await actorFromSessionToken(token) : null;
  return actor && (await admittedByFeed(actor.principal.id, actor.principal.kind)) ? actor : null;
}

export async function setSessionCookie(token: string): Promise<void> {
  (await cookies()).set(SESSION_COOKIE, token, { ...attrs(), expires: new Date(Date.now() + SESSION_COOKIE_HORIZON_MS) });
}

/** Cookie-setting POSTs must come from this origin (login-CSRF guard). */
export function isSameOrigin(req: Request): boolean {
  return sharedSameOrigin({ origin: req.headers.get("origin"), secFetchSite: req.headers.get("sec-fetch-site") }, env().BASE_URL, "fetch-metadata");
}

/**
 * The client's address: the RIGHT-most X-Forwarded-For hop, the one our proxy wrote. The left-most is the
 * client's to choose, so keying a limit on it mints a fresh bucket per request. The app must sit behind
 * such a proxy.
 */
export function clientIp(headers: Pick<Headers, "get">): string | undefined {
  return sharedClientIp(headers, { hop: "last" });
}

export function requestMeta(req: Request): { ip?: string; userAgent?: string } {
  return { ip: clientIp(req.headers), userAgent: req.headers.get("user-agent") ?? undefined };
}
