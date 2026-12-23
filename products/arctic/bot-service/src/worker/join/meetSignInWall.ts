import type { Page } from "playwright";
import { sleep } from "../async.js";
import { generateTotp } from "../../totp.js";

/**
 * Google sometimes sends a Meet link to accounts.google.com ("Verify it's you"). Classified by host and path,
 * never by wording. With BOT_GOOGLE_PASSWORD the worker walks the confirm page and the password challenge;
 * anything else fails loudly.
 * Keep the words "Connect bot account": components/MeetingView.tsx matches them to offer the sign-in link.
 */
export function signInWallReason(url: string): string | null {
  return hostOf(url) === "accounts.google.com"
    ? "Google is asking the bot account to sign in again (a security re-verification, " +
        "not a Meet refusal). Re-authenticate it via app → Settings → Connect bot account, " +
        "then send the bot back in."
    : null;
}

/**
 * Meet opens a call as the profile's first signed-in account (`authuser=0`), which may be an old one.
 * `authuser=<email>` picks the connected account wherever it sits. Only a Meet link without its own `authuser`
 * is changed.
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

/** Null off accounts.google.com, which means do not touch the page and never type the password. */
export function classifySignInStep(url: string): SignInStep | null {
  if (hostOf(url) !== "accounts.google.com") return null;
  const path = new URL(url).pathname;
  if (path.includes("/signin/confirmidentifier")) return "confirm";
  if (path.includes("/signin/challenge/pwd")) return "password";
  // Clearable only with a 2FA setup key.
  if (path.includes("/signin/challenge/totp")) return "totp";
  return "unsupported";
}

const CLEAR_DEADLINE_MS = 60_000;

/**
 * True once the page has left accounts.google.com. Call it at most once per join: a wrong password must never
 * retry into a Google lockout. Typed only on a `password` step, with the host checked every tick, and never
 * logged, errors included. `totpSecret` clears an authenticator step the same way: one code, submitted once.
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
  // After this, still being on the challenge means the code was refused.
  const TOTP_SETTLE_MS = 4_000;
  const TOTP_FIELD = 'input[name="totpPin"], input[type="tel"], input[autocomplete="one-time-code"]';

  while (Date.now() < deadline) {
    if (signal?.aborted) return false;

    const step = classifySignInStep(page.url());
    if (step === null) return true;
    if (step === "unsupported") return false;
    if (step === "totp" && !totpSecret) return false; // No key: a person has to do it.
    // No password, only a 2FA key: hand it back rather than fill an empty form for ever.
    if (step === "password" && !password) return false;

    try {
      if (step === "totp") {
        if (!totpSubmitted) {
          const code = generateTotp(totpSecret!);
          if (!code) return false; // An unusable key must not spin to the deadline.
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
          // An empty field shown again means refused; otherwise wait a few seconds. Never a second code, which could end
          // in a lockout.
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
          // Check something landed before Enter, or an empty form spends the attempt.
          const filled = (await input.inputValue().catch(() => "")).length > 0;
          if (filled) {
            await input.press("Enter", { timeout: 2000 });
            passwordSubmitted = true;
          }
        }
      } else {
        // Google may be slow, or it may have refused the password: an empty password box after a submit means refused,
        // so stop rather than retry into a lockout.
        const input = page.locator('input[type="password"]').first();
        if (await input.isVisible().catch(() => false)) {
          const value = await input.inputValue().catch(() => "");
          if (value.length === 0) return false;
        }
      }
    } catch {
      // Clicks race Google's redirects; the next tick classifies again.
    }

    await sleep(1000, signal);
  }
  return false;
}
