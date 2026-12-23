import { rateLimitInfo } from "@codefox/shared/http/rate-limit.ts";
import { env } from "@/lib/config/env";
import { CAPTCHA_SCRIPT, type CaptchaProvider, type PublicCaptcha } from "./captcha-public";
import type { FormRow } from "./forms";

/**
 * A filled honeypot is answered as a sign-up and nothing is kept; a submit faster than a person types is never
 * refused: it counts twice towards a burst and must confirm by email. A captcha, only when the server has keys,
 * switches on by itself for a day after a burst on one form.
 * `verifyCaptcha` is a small copy of Pampas' (`products/pampas/lib/anti-spam/captcha.ts`): token and secret only,
 * never the visitor's address, and any failure is a no.
 */

export const FORM_GUARDS = {
  perIp: { max: 30, windowMs: 60_000 },
  burst: { max: 60, windowMs: 10 * 60_000 },
  minFillMs: 2_000,
  captchaForMs: 24 * 60 * 60_000,
  views: { max: 120, windowMs: 60_000 },
} as const;

export const submitAllowed = (ip: string): boolean => rateLimitInfo("growth-form-ip", ip, FORM_GUARDS.perIp).ok;

/** Whether `ip` may be shown a confirm page now (a scraper walking tokens meets this long before anything). */
export const viewAllowed = (ip: string): boolean => rateLimitInfo("growth-form-view", ip, FORM_GUARDS.views).ok;

/** Whether `ip` may be shown a Pampas-hosted form now (`/api/public/forms/<key>/show` writes a row each time, so it has its own, tighter allowance). */
export const showAllowed = (ip: string): boolean => rateLimitInfo("growth-form-show", ip, { max: 60, windowMs: 60_000 }).ok;

/** Count a submit towards the form's burst; true once the burst is over the line. A signal counts twice. */
export function burstOver(formId: string, signal: boolean): boolean {
  let ok = rateLimitInfo("growth-form-burst", formId, FORM_GUARDS.burst).ok;
  if (signal) ok = rateLimitInfo("growth-form-burst", formId, FORM_GUARDS.burst).ok && ok;
  return !ok;
}

/** Null unless the server has all three keys. */
export function captchaPublic(): PublicCaptcha | null {
  const e = env();
  return e.CAPTCHA_PROVIDER && e.CAPTCHA_SITE_KEY && e.CAPTCHA_SECRET ? { provider: e.CAPTCHA_PROVIDER, siteKey: e.CAPTCHA_SITE_KEY, script: CAPTCHA_SCRIPT[e.CAPTCHA_PROVIDER] } : null;
}

export const captchaOn = (form: Pick<FormRow, "captchaUntil">, now: Date = new Date()): boolean =>
  captchaPublic() !== null && form.captchaUntil !== null && form.captchaUntil.getTime() > now.getTime();

const VERIFY_URL: Record<CaptchaProvider, string> = {
  turnstile: "https://challenges.cloudflare.com/turnstile/v0/siteverify",
  hcaptcha: "https://api.hcaptcha.com/siteverify",
};

/** Ask the provider whether a visitor's token is good. No keys, no token, a no, a timeout or any error: false. */
export async function verifyCaptcha(token: string | null | undefined): Promise<boolean> {
  const e = env();
  if (!token || !e.CAPTCHA_PROVIDER || !e.CAPTCHA_SECRET) return false;
  try {
    const res = await fetch(VERIFY_URL[e.CAPTCHA_PROVIDER], {
      method: "POST",
      body: new URLSearchParams({ secret: e.CAPTCHA_SECRET, response: token }),
      signal: AbortSignal.timeout(10_000),
    });
    const json = (await res.json().catch(() => ({}))) as { success?: unknown };
    return res.ok && json.success === true;
  } catch {
    return false;
  }
}

export { CAPTCHA_FIELD } from "./captcha-public";
