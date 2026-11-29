import "server-only";
import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { safeReturnPath } from "@codefox/shared/auth/return-path.ts";
import { isSameOrigin } from "@codefox/shared/auth/same-origin.ts";
import { rateLimit } from "@codefox/shared/http/rate-limit.ts";
import { withBasePath } from "@codefox/shared/http/base-path.ts";
import { mintSessionCookie, secureCookies } from "./codefox-sso";
import { appBaseOr, appUrl, passwordConfigured } from "./deployment";
import { authorizePassword } from "./password-accounts";
import { clientIp } from "./password-lockout";
import type { AppUser } from "./tenancy";

/**
 * What the four password form routes under `/api/auth/password/` share. They
 * are plain HTML form posts (the sign-in screen works without JavaScript), so
 * every answer is a 303 back to a page, never JSON and never a 307 that would
 * re-POST, and nothing personal rides in the URL: a refused form comes back
 * with an error code only. What the person typed that is not a secret (an
 * email, a name) comes back in a two-minute cookie scoped to /signin
 * (`refuse`, `keptFields`), so a refusal does not throw it away; a password
 * never does.
 *
 * The session is minted the way the Codefox Auth leg mints it
 * (`mintSessionCookie`): an Auth.js v5 JWT under this app's `AUTH_SECRET`,
 * read by the same `jwt`/`session` callbacks and the same deactivation check
 * on every request.
 */

export type FormFields = Record<string, string>;

export async function readForm(req: Request): Promise<FormFields> {
  const out: FormFields = {};
  try {
    const form = await req.formData();
    for (const [k, v] of form.entries()) if (typeof v === "string") out[k] = v;
  } catch {
    /* an empty or malformed body reads as no fields */
  }
  return out;
}


/** 303 to a same-origin path. */
export function seeOther(req: Request, path: string): NextResponse {
  return NextResponse.redirect(appUrl(path, req.url), 303);
}

export function withParam(path: string, key: string, value: string): string {
  const url = new URL(path, "http://x");
  url.searchParams.set(key, value);
  return url.pathname + url.search;
}

/** The cookie that carries a refused form's non-secret fields back to it. */
export const KEPT_COOKIE = "arctic-form-kept";

/** The fields a refusal may hand back: never a password, never a token. */
export interface KeptFields {
  email?: string;
  name?: string;
}

/**
 * 303 back to `back` with `?error=<code>`, carrying what was typed that is
 * not a secret, so the screen can fill it in again (den gate G7: a refusal
 * keeps what was typed). httpOnly, two minutes, and only sent to /signin.
 *
 * The value names the form it belongs to (a digest of `back`, so an invite
 * token never sits in a cookie), and `keptFields` hands it only to that form:
 * on a shared browser, one invitation's typed name never fills another's.
 */
export function refuse(req: Request, back: string, code: string, kept: KeptFields = {}): NextResponse {
  const res = seeOther(req, withParam(back, "error", code));
  const value: KeptFields & { for?: string } = {};
  if (kept.email) value.email = kept.email.slice(0, 320);
  if (kept.name) value.name = kept.name.slice(0, 120);
  if (value.email || value.name) {
    value.for = keptFor(back);
    res.cookies.set(KEPT_COOKIE, JSON.stringify(value), {
      httpOnly: true,
      sameSite: "lax",
      secure: secureCookies(),
      path: withBasePath("/signin"),
      maxAge: 120,
    });
  }
  return res;
}

/** Which form a kept value belongs to: a digest of the path it was refused back to. */
export function keptFor(back: string): string {
  return createHash("sha256").update(back).digest("base64url").slice(0, 22);
}

/**
 * Reads `refuse`'s cookie for the form at `back` (the same path the route
 * refused to, `?error` aside). A value written for another form, or anything
 * malformed, reads as nothing kept.
 */
export function keptFields(raw: string | undefined, back: string): KeptFields {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return {};
    const { email, name, for: owner } = parsed as Record<string, unknown>;
    if (owner !== keptFor(back)) return {};
    return {
      ...(typeof email === "string" ? { email: email.slice(0, 320) } : {}),
      ...(typeof name === "string" ? { name: name.slice(0, 120) } : {}),
    };
  } catch {
    return {};
  }
}

/**
 * Refuse what these routes must never serve: the door being shut, a
 * cross-site form (login CSRF: planting an attacker's session in a victim's
 * browser), and a flood from one address. Returns the response to send, or
 * null to go on.
 */
export function guard(req: Request, opts: { bucket: string; max: number; back: string }): NextResponse | null {
  if (!passwordConfigured()) return seeOther(req, "/signin");
  const sameOrigin = isSameOrigin(
    { origin: req.headers.get("origin"), secFetchSite: req.headers.get("sec-fetch-site") },
    appBaseOr(req.url),
    "allow",
  );
  if (!sameOrigin) return new NextResponse("Cross-origin form refused", { status: 403 });
  if (!rateLimit(`arctic-password-${opts.bucket}`, clientIp(req.headers), { max: opts.max, windowMs: 15 * 60_000 })) {
    return seeOther(req, withParam(opts.back, "error", "rate_limited"));
  }
  return null;
}

/** Where a successful sign-in lands: the form's `next`, if it is ours. */
export function landing(fields: FormFields): string {
  const next = safeReturnPath(fields.next);
  return next && !next.startsWith("/signin") ? next : "/";
}

/** 303 to `path` carrying a fresh session for `user`. */
export async function signedIn(req: Request, user: AppUser, path: string): Promise<NextResponse> {
  const res = seeOther(req, path);
  const session = await mintSessionCookie(user);
  res.cookies.set(session.name, session.value, session.options);
  return res;
}

/**
 * Sign in with a password just set (first run, invitation): the same checks
 * as any sign-in (`authorizePassword`: console revocation, deactivation,
 * allowlist), then a session. A refusal lands on the sign-in screen.
 */
export async function signInAfterSet(req: Request, email: string, password: string): Promise<NextResponse> {
  const result = await authorizePassword({ email, password, ip: clientIp(req.headers) });
  if (!result.ok) {
    return seeOther(req, withParam("/signin", "error", result.reason === "denied" ? "AccessDenied" : "CredentialsSignin"));
  }
  const res = await signedIn(req, result.user, "/");
  // Signed in: whatever a refusal kept for the form is spent.
  res.cookies.set(KEPT_COOKIE, "", { httpOnly: true, sameSite: "lax", secure: secureCookies(), path: withBasePath("/signin"), maxAge: 0 });
  return res;
}
