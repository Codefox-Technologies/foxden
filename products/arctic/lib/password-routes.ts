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
 * Plain HTML form posts, so every answer is a 303 to a page, never a 307 that would post again. Nothing
 * personal rides in the URL: a refusal carries an error code, and what was typed comes back in a two-minute
 * cookie (`refuse`), never a password.
 */

export type FormFields = Record<string, string>;

export async function readForm(req: Request): Promise<FormFields> {
  const out: FormFields = {};
  try {
    const form = await req.formData();
    for (const [k, v] of form.entries()) if (typeof v === "string") out[k] = v;
  } catch {
    /* An empty or malformed body has no fields. */
  }
  return out;
}


export function seeOther(req: Request, path: string): NextResponse {
  return NextResponse.redirect(appUrl(path, req.url), 303);
}

export function withParam(path: string, key: string, value: string): string {
  const url = new URL(path, "http://x");
  url.searchParams.set(key, value);
  return url.pathname + url.search;
}

export const KEPT_COOKIE = "arctic-form-kept";

/** Never a password, never a token. */
export interface KeptFields {
  email?: string;
  name?: string;
}

/**
 * The cookie is httpOnly, two minutes, and only sent to /signin. It names its form by a digest of `back`, so
 * an invite token never sits in a cookie, and one invitation's typed name never fills another's.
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

/** A digest of the path it was refused back to. */
function keptFor(back: string): string {
  return createHash("sha256").update(back).digest("base64url").slice(0, 22);
}

/** A value written for another form, or a malformed one, reads as nothing. */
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
 * Refuses a shut door, a cross-site form (it could plant an attacker's session in a victim's browser) and a
 * flood from one address. Null to go on.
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

/** The form's `next`, if it is ours. */
export function landing(fields: FormFields): string {
  const next = safeReturnPath(fields.next);
  return next && !next.startsWith("/signin") ? next : "/";
}

export async function signedIn(req: Request, user: AppUser, path: string): Promise<NextResponse> {
  const res = seeOther(req, path);
  const session = await mintSessionCookie(user);
  res.cookies.set(session.name, session.value, session.options);
  return res;
}

/** The same checks as any sign-in (`authorizePassword`). */
export async function signInAfterSet(req: Request, email: string, password: string): Promise<NextResponse> {
  const result = await authorizePassword({ email, password, ip: clientIp(req.headers) });
  if (!result.ok) {
    return seeOther(req, withParam("/signin", "error", result.reason === "denied" ? "AccessDenied" : "CredentialsSignin"));
  }
  const res = await signedIn(req, result.user, "/");
  res.cookies.set(KEPT_COOKIE, "", { httpOnly: true, sameSite: "lax", secure: secureCookies(), path: withBasePath("/signin"), maxAge: 0 });
  return res;
}
