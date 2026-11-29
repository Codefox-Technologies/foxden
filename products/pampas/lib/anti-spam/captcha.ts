import type { FormSettings } from "@/lib/db/schema";
import { captchaKeys, captchaVerifyUrl, type CaptchaProvider } from "./captcha-keys";

/** How long a tripped form keeps demanding captcha in on_signal mode (§9/§10). */
export const CAPTCHA_TRIP_MS = 24 * 60 * 60 * 1000;
/** Per-form soft submit ceiling; breaching it trips the captcha slot, never a 429 (§9 e). */
export const SOFT_SUBMITS_PER_HOUR = 100;

/** The provider + site key the public form payload may expose: null when no keys are set, on the server or in Settings. */
export async function captchaPublic(): Promise<{ provider: CaptchaProvider; siteKey: string } | null> {
  const keys = await captchaKeys();
  return keys ? { provider: keys.provider, siteKey: keys.siteKey } : null;
}

/**
 * Whether the form has an EFFECTIVE captcha (§8's auto-reply gate): a
 * provider is configured AND the mode is one `captchaRequired` can answer
 * true for. Unset mode means no captcha (the same default as
 * `captchaRequired` below), and with no provider configured even "always"
 * is inert — an unreachable wall is no wall.
 */
export async function formHasCaptcha(settings: FormSettings | null | undefined): Promise<boolean> {
  const mode = settings?.antiSpam?.captcha;
  if (mode !== "always" && mode !== "on_signal") return false;
  return (await captchaPublic()) !== null;
}

/** Whether this submit must present a valid captcha token. Test mode skips the
 * wall exactly as it skips the spam signals (ruling: the preview promise). */
export async function captchaRequired(
  form: { settings: FormSettings | null; captchaTrippedAt: Date | null },
  ctx: { signalsFired: boolean; testMode: boolean; now?: number },
): Promise<boolean> {
  if (ctx.testMode || !(await captchaPublic())) return false;
  const mode = form.settings?.antiSpam?.captcha;
  if (mode === "always") return true;
  if (mode !== "on_signal") return false;
  if (ctx.signalsFired) return true;
  const now = ctx.now ?? Date.now();
  return form.captchaTrippedAt !== null && now - form.captchaTrippedAt.getTime() < CAPTCHA_TRIP_MS;
}

/** How long a siteverify call may take before the submit is answered captcha_required. */
export const VERIFY_TIMEOUT_MS = 10_000;

/** Provider error codes that mean the SERVER is misconfigured (a wrong or missing
 * secret, a malformed request), not that the respondent failed: every respondent
 * is walled until an operator fixes it, so these are logged. A bad, spent or
 * expired token is the respondent's and stays quiet. */
const OPERATOR_ERRORS = new Set(["missing-input-secret", "invalid-input-secret", "bad-request", "sitekey-secret-mismatch", "not-using-dummy-secret", "not-using-dummy-passcode"]);

/** Verify a respondent's captcha token with the configured provider.
 * Privacy floor: the POST carries the token + secret ONLY — the respondent's
 * IP is never sent (no `remoteip` field). Missing token, provider "no",
 * or any network/parse failure or timeout all → false. */
export async function verifyCaptchaToken(token: string | undefined): Promise<boolean> {
  if (!token) return false;
  const keys = await captchaKeys();
  if (!keys) return false;
  const where = keys.source === "server" ? "CAPTCHA_SECRET and CAPTCHA_SITE_KEY" : "the keys in Settings";
  try {
    const res = await fetch(captchaVerifyUrl(keys.provider), {
      method: "POST",
      body: new URLSearchParams({ secret: keys.secret, response: token }),
      signal: AbortSignal.timeout(VERIFY_TIMEOUT_MS),
    });
    // Turnstile answers a bad secret with HTTP 400 and the reason in the body, so the
    // body is read whatever the status.
    const json = (await res.json().catch(() => ({}))) as { success?: unknown; "error-codes"?: unknown };
    if (res.ok && json.success === true) return true;
    const codes = Array.isArray(json["error-codes"]) ? json["error-codes"].filter((c): c is string => typeof c === "string") : [];
    const operator = codes.filter((c) => OPERATOR_ERRORS.has(c));
    if (operator.length > 0) console.warn(`[captcha] ${keys.provider} rejected the server's configuration (${operator.join(", ")}): check ${where}`);
    else if (!res.ok) console.warn(`[captcha] ${keys.provider} siteverify answered HTTP ${res.status}`);
    return false;
  } catch (err) {
    console.warn(`[captcha] ${keys.provider} siteverify failed: ${err instanceof Error ? err.name : "error"}`);
    return false;
  }
}
