import { createHash } from "node:crypto";
import type { Page } from "playwright";
import { sleep } from "../async.js";
import { MICROSOFT, isMicrosoftLoginUrl, microsoftAccountTile } from "../../microsoftLogin.js";

/**
 * For a host that admits signed-in Zoom users only: Zoom sends the guest to `zoom.us/signin`. The rules of
 * `meetSignInWall.ts` hold: classify by host and path, type credentials only on Zoom's own sign-in page
 * (checked every tick), never log them, and end in `false` rather than retry, because retrying a password form
 * locks accounts.
 * An account that signs in with Microsoft is sent there: pick its own row, answer "Stay signed in?", and type
 * nothing, because the Zoom password is not Microsoft's.
 */

export type ZoomSignInStep = "signin" | "zoom" | "foreign";

/**
 * `signin` is the only page credentials may be typed on; `zoom` is any other zoom.us page; `foreign` is
 * anywhere else.
 */
export function classifyZoomSignInStep(value: string): ZoomSignInStep {
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    if (url.protocol !== "https:" || (host !== "zoom.us" && !host.endsWith(".zoom.us"))) {
      return "foreign";
    }
    return /^\/signin(?:\/|$)/i.test(url.pathname) ? "signin" : "zoom";
  } catch {
    return "foreign";
  }
}

const EMAIL_INPUT_SELECTOR = '#email, input[name="email"], input[type="email"]';
const PASSWORD_INPUT_SELECTOR = '#password, input[name="password"], input[type="password"]';

/** A verification code or captcha runs it out. */
const SIGN_IN_DEADLINE_MS = 60_000;
const TILE_RECLICK_MS = 5_000;

/**
 * A digest. A pair Zoom refused is never typed again by this process, or every sign-in-only meeting would
 * retry it until the account locks. Changing either in Settings clears it.
 */
let refusedDigest: string | null = null;
const digestOf = (email: string, password: string): string =>
  createHash("sha256").update(`${email}\0${password}`).digest("hex");

export function zoomCredentialsRefused(email: string, password: string): boolean {
  return refusedDigest === digestOf(email, password);
}

export interface ZoomSignInOptions {
  /**
   * For a sign-in that typed no password: does the browser hold a Zoom session now? Null: cannot tell. Without
   * it, only a submitted password counts.
   */
  confirmSession?: () => Promise<boolean | null>;
}

/**
 * Call it at most once per join. False on any other SSO, a rejected password, a challenge or the deadline. A
 * Microsoft account passes through a zoom.us page before its provider, so it counts as signed in only when
 * `confirmSession` says so. Errors become the false return, so no credential reaches a log in a message.
 */
export async function signInToZoom(
  page: Page,
  email: string,
  password: string,
  signal?: AbortSignal,
  opts: ZoomSignInOptions = {},
): Promise<boolean> {
  const deadline = Date.now() + SIGN_IN_DEADLINE_MS;
  let passwordSubmitted = false;
  let emailSubmitted = false;
  let viaMicrosoft = false;
  let tileClickedAt = 0;
  if (password && zoomCredentialsRefused(email, password)) return false;

  while (Date.now() < deadline) {
    if (signal?.aborted) return false;

    const url = page.url();
    if (isMicrosoftLoginUrl(url)) {
      viaMicrosoft = true;
      const microsoft = await onMicrosoftPage(page, email, tileClickedAt);
      if (microsoft === "needs_person") return false;
      if (microsoft === "clicked_tile") tileClickedAt = Date.now();
      await sleep(1000, signal);
      continue;
    }

    const step = classifyZoomSignInStep(url);
    if (step === "zoom") {
      if (passwordSubmitted) return true;
      if (!viaMicrosoft && !emailSubmitted) return false;
      // Signed in only once Zoom says so.
      if (!opts.confirmSession) return viaMicrosoft;
      if ((await opts.confirmSession().catch(() => null)) === true) return true;
      await sleep(1000, signal);
      continue;
    }
    if (step === "foreign") return false;

    try {
      const emailInput = page.locator(EMAIL_INPUT_SELECTOR).first();
      const passwordInput = page.locator(PASSWORD_INPUT_SELECTOR).first();
      const emailVisible = await emailInput.isVisible().catch(() => false);
      const passwordVisible = await passwordInput.isVisible().catch(() => false);

      if (passwordVisible && !passwordSubmitted && !password) {
        // No Zoom password to type: a person has to look.
        return false;
      }
      if (passwordSubmitted) {
        // Zoom may be slow, or it may have refused the password: an empty password box means refused, so never type it
        // a second time.
        if (passwordVisible && (await passwordInput.inputValue().catch(() => "")) === "") {
          refusedDigest = digestOf(email, password);
          return false;
        }
      } else if (passwordVisible) {
        // One form, or the second step of two.
        if (emailVisible && (await emailInput.inputValue().catch(() => "")).trim() !== email) {
          await emailInput.fill(email, { timeout: 2000 });
        }
        await passwordInput.fill(password, { timeout: 2000 });
        // A missed fill must not submit an empty form and spend the attempt.
        if ((await passwordInput.inputValue().catch(() => "")).length > 0) {
          await passwordInput.press("Enter", { timeout: 2000 });
          passwordSubmitted = true;
        }
      } else if (emailVisible) {
        // Zoom can re-render under the first Enter, so it is pressed again on a later tick.
        if ((await emailInput.inputValue().catch(() => "")).trim() !== email) {
          await emailInput.fill(email, { timeout: 2000 });
        }
        if (!emailSubmitted) {
          await emailInput.press("Enter", { timeout: 2000 });
          emailSubmitted = true;
        }
      }
    } catch {
      // Fills race Zoom's re-renders; the next tick classifies again.
    }

    await sleep(1000, signal);
  }
  return false;
}

type MicrosoftPageResult = "clicked_tile" | "clicked_yes" | "waiting" | "needs_person";

/** A password, a code or a phone prompt needs a person. Never types anything. */
async function onMicrosoftPage(page: Page, email: string, tileClickedAt: number): Promise<MicrosoftPageResult> {
  const visible = (selector: string) =>
    page
      .locator(selector)
      .first()
      .isVisible()
      .catch(() => false);
  try {
    if (await visible(MICROSOFT.picker)) {
      const tile = page.locator(microsoftAccountTile(email)).first();
      if (!(await tile.isVisible().catch(() => false))) return "needs_person";
      if (Date.now() - tileClickedAt < TILE_RECLICK_MS) return "waiting";
      await tile.click({ timeout: 2000 });
      return "clicked_tile";
    }
    if (await visible(MICROSOFT.kmsi)) {
      await page.locator(MICROSOFT.yes).first().click({ timeout: 2000 });
      return "clicked_yes";
    }
    for (const selector of [MICROSOFT.password, MICROSOFT.code, MICROSOFT.number, MICROSOFT.approve, MICROSOFT.email]) {
      if (await visible(selector)) return "needs_person";
    }
  } catch {
    // A click raced Microsoft's redirect; the next tick looks again.
  }
  return "waiting";
}
