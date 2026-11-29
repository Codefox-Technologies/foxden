import type { Page } from "playwright";
import { sleep } from "../async.js";
import { generateTotp } from "../../totp.js";

/**
 * Detect — and, with a break-glass password, clear — the Google sign-in wall
 * a Meet join can silently run into.
 *
 * Google periodically flags the bot account's session ("Verify it's you —
 * please sign in again") and redirects the meeting URL to accounts.google.com.
 * The join loop used to poll that page blind until its deadline and then
 * report a generic green-room timeout — incident, twice in one
 * morning. The URL is the reliable tell (the page copy varies by challenge
 * type), so everything here classifies by host + path, never by wording.
 *
 * With BOT_GOOGLE_PASSWORD configured, the worker walks the two steps this
 * wall actually presents — the confirm-identifier page (a lone Next button)
 * and the password challenge — then lands back on Meet and lets the join
 * state machine resume. Anything else (2FA, captcha, rejection) is
 * deliberately out of scope: fail loudly rather than flail against a page we
 * don't understand.
 *
 * Keep the "Connect bot account" wording — components/MeetingView.tsx matches
 * it to decide whether to offer the sign-in link on a failed meeting.
 */
export function signInWallReason(url: string): string | null {
  return hostOf(url) === "accounts.google.com"
    ? "Google is asking the bot account to sign in again (a security re-verification, " +
        "not a Meet refusal). Re-authenticate it via app → Settings → Connect bot account, " +
        "then send the bot back in."
    : null;
}

/**
 * Pin a Meet link to the connected bot account.
 *
 * Meet opens a call as the browser profile's FIRST signed-in Google account
 * (`authuser=0`), not the one the admin connected. A profile that also holds an
 * older login (a stale one at index 0, the connected bot account at
 * index 1) therefore hit that stale session's "Verify it's you" wall on every
 * join, while the connected account sat unused beside it. `authuser=<email>`
 * makes Meet pick the account by address wherever it sits in the profile.
 *
 * Only a Meet link without its own `authuser` is touched, and only when a
 * connected address is known; anything else comes back unchanged.
 */
export function meetUrlForAccount(url: string, email: string | null | undefined): string {
  if (!email) return url;
  try {
    const u = new URL(url);
    if (u.protocol !== "https:" || u.hostname !== "meet.google.com") return url;
    if (u.searchParams.has("authuser")) return url;
    u.searchParams.set("authuser", email);
    return u.toString();
  } catch {
    return url;
  }
}

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
}

export type SignInStep = "confirm" | "password" | "totp" | "unsupported";

/**
 * Which wall page we are on. Null off accounts.google.com — the caller must
 * treat that as "do not touch, and above all do not type the password".
 */
export function classifySignInStep(url: string): SignInStep | null {
  if (hostOf(url) !== "accounts.google.com") return null;
  const path = new URL(url).pathname;
  if (path.includes("/signin/confirmidentifier")) return "confirm";
  if (path.includes("/signin/challenge/pwd")) return "password";
  // The authenticator step: clearable only when a 2FA setup key is configured.
  if (path.includes("/signin/challenge/totp")) return "totp";
  return "unsupported";
}

/** One wall-clear attempt gets this long before we fall back to failing. */
const CLEAR_DEADLINE_MS = 60_000;

/**
 * Drive the re-verification to completion with the break-glass password.
 * True when the page is back off accounts.google.com (the join loop resumes
 * from there); false on anything else — unsupported challenge, rejected
 * password, timeout. Callers attempt this at most ONCE per join: a wrong
 * password must never retry-loop its way into a Google lockout.
 *
 * The password is typed only on a `password` step (host-checked every tick),
 * and never logged — including through errors, which are swallowed into the
 * false return.
 *
 * `totpSecret`, when given, clears the authenticator step the same way: one
 * generated code, submitted once. Without it, a `totp` step is unsupported and
 * the join fails for a person to re-authenticate, exactly as before.
 */
export async function clearSignInWall(
  page: Page,
  password: string,
  signal?: AbortSignal,
  totpSecret?: string
): Promise<boolean> {
  const deadline = Date.now() + CLEAR_DEADLINE_MS;
  let passwordSubmitted = false;
  let totpSubmitted = false;
  let totpSubmittedAt = 0;
  // After a submitted code, how long to let Google navigate on before we treat
  // "still on the challenge" as a rejection, bounded so a stale code cannot
  // hold the join on this wall for the whole deadline.
  const TOTP_SETTLE_MS = 4_000;
  const TOTP_FIELD = 'input[name="totpPin"], input[type="tel"], input[autocomplete="one-time-code"]';

  while (Date.now() < deadline) {
    if (signal?.aborted) return false;

    const step = classifySignInStep(page.url());
    if (step === null) return true; // navigated off accounts.google.com — cleared
    if (step === "unsupported") return false;
    if (step === "totp" && !totpSecret) return false; // no key: hand back to a person
    // A password step we can't type on (no password, only a 2FA key configured)
    // is not ours to clear: hand it back rather than fill an empty form forever.
    if (step === "password" && !password) return false;

    try {
      if (step === "totp") {
        if (!totpSubmitted) {
          const code = generateTotp(totpSecret!);
          if (!code) return false; // an unusable key must not spin to the deadline
          const input = page.locator(TOTP_FIELD).first();
          if (await input.isVisible().catch(() => false)) {
            await input.fill(code, { timeout: 2000 });
            if ((await input.inputValue().catch(() => "")).length > 0) {
              await input.press("Enter", { timeout: 2000 });
              totpSubmitted = true;
              totpSubmittedAt = Date.now();
            }
          }
        } else {
          // Still on the challenge after submitting the one code we get: a
          // re-shown empty field is the definite rejection tell; otherwise give
          // Google a few seconds to navigate, then conclude it was refused:
          // never a second code, which could retry into a lockout.
          const input = page.locator(TOTP_FIELD).first();
          if (await input.isVisible().catch(() => false)) {
            if ((await input.inputValue().catch(() => "")).length === 0) return false;
          }
          if (Date.now() - totpSubmittedAt > TOTP_SETTLE_MS) return false;
        }
      } else if (step === "confirm") {
        await page.getByRole("button", { name: "Next" }).first().click({ timeout: 2000 });
      } else if (!passwordSubmitted) {
        const input = page.locator('input[type="password"]').first();
        if (await input.isVisible().catch(() => false)) {
          await input.fill(password, { timeout: 2000 });
          // Belt and braces: verify something actually landed before Enter, so
          // a missed fill doesn't submit an empty form and burn the attempt.
          const filled = (await input.inputValue().catch(() => "")).length > 0;
          if (filled) {
            await input.press("Enter", { timeout: 2000 });
            passwordSubmitted = true;
          }
        }
      } else {
        // Password submitted but still on the challenge page: either Google is
        // slow (keep waiting) or it re-rendered the form after rejecting the
        // password. An empty, re-visible password box after a submit is the
        // rejection tell — bail rather than retry into a lockout.
        const input = page.locator('input[type="password"]').first();
        if (await input.isVisible().catch(() => false)) {
          const value = await input.inputValue().catch(() => "");
          if (value.length === 0) return false;
        }
      }
    } catch {
      // Clicks/fills race Google's own redirects; the next tick re-classifies.
    }

    await sleep(1000, signal);
  }
  return false;
}
