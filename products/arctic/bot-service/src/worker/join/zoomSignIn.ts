import { createHash } from "node:crypto";
import type { Page } from "playwright";
import { sleep } from "../async.js";
import { MICROSOFT, isMicrosoftLoginUrl, microsoftAccountTile } from "../../microsoftLogin.js";

/**
 * Sign the notetaker into Zoom when a join is sent to Zoom's sign-in page.
 *
 * A host whose account has "Only authenticated meeting participants and
 * webinar attendees can join" on navigates every browser guest to
 * `zoom.us/signin`. With BOT_ZOOM_EMAIL and BOT_ZOOM_PASSWORD configured
 * (Settings → Install), the join module hands the page here once, so a
 * self-hosted install needs no Connect session over noVNC to reach those
 * meetings.
 *
 * Same discipline as `meetSignInWall.ts`: everything classifies by host and
 * path, never by page wording; the credentials are typed only while the tab is
 * on Zoom's own sign-in page (re-checked every tick) and never logged; and
 * anything this flow does not understand (SSO, a verification code, a
 * captcha, a rejected password) ends in `false` rather than a retry, because a
 * retry loop against a password form is how an account gets locked.
 *
 * One provider is understood: a Zoom account that signs in with Microsoft.
 * Zoom sends it to Microsoft's own sign-in with "Pick an account"; there this
 * flow picks the account's own row and answers "Stay signed in?" Yes, and
 * types nothing (the Zoom password is not Microsoft's). With the Teams
 * account's Microsoft sign-in lent to the browser first (microsoftSession.ts),
 * that is the whole sign-in; a Microsoft page that wants a password or a code
 * still ends in `false`.
 */

export type ZoomSignInStep = "signin" | "zoom" | "foreign";

/**
 * Where a sign-in attempt stands. `signin` is Zoom's own sign-in page, the only
 * place credentials may be typed; `zoom` is any other zoom.us page (the sign-in
 * finished); `foreign` is anywhere else (an SSO provider, an unparsable URL).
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

/** One attempt gets this long; a verification code or captcha runs it out. */
const SIGN_IN_DEADLINE_MS = 60_000;
/** Microsoft's "Pick an account" row is clicked again only after this long. */
const TILE_RECLICK_MS = 5_000;

/**
 * The email and password Zoom last refused, as a digest. "Once per join" alone
 * still typed a wrong password into every sign-in-only meeting and every Try
 * again, which is how an account gets locked. Once refused, the pair is never
 * typed again by this process; changing either one in Settings clears it.
 */
let refusedDigest: string | null = null;
const digestOf = (email: string, password: string): string =>
  createHash("sha256").update(`${email}\0${password}`).digest("hex");

/** Whether Zoom already refused exactly this email and password. */
export function zoomCredentialsRefused(email: string, password: string): boolean {
  return refusedDigest === digestOf(email, password);
}

/** Test seam: forget a refusal. */
export function resetZoomCredentialsRefusal(): void {
  refusedDigest = null;
}

export interface ZoomSignInOptions {
  /**
   * Ground truth for a sign-in that typed no password (an account that signs
   * in with Microsoft): does the browser now hold a Zoom session? Null when it
   * can't tell. Without it, only a submitted password counts as signed in.
   */
  confirmSession?: () => Promise<boolean | null>;
}

/**
 * Drive Zoom's sign-in form with the configured account. True once the tab has
 * left the sign-in page for another zoom.us page after the password went in,
 * or, for an account that signs in with Microsoft, once `confirmSession` says
 * the browser holds a Zoom session (an SSO account hops through a zoom.us page
 * before its provider, which is not a sign-in); false on any other SSO, a
 * rejected password, a challenge, or the deadline. Callers attempt this at
 * most ONCE per join. Errors are swallowed into the false return so neither
 * credential can reach a log through an exception message.
 *
 * `password` may be empty for an account that signs in with Microsoft: then a
 * Zoom password box ends the attempt rather than being typed into.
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
      // Back from Microsoft, or a zoom.us hop after the email: signed in only
      // once Zoom says so. Without a way to ask, only a password counts.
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
        // An account with no Zoom password configured (it signs in with
        // Microsoft) was asked for one: nothing to type, a person has to look.
        return false;
      }
      if (passwordSubmitted) {
        // Still on the form after submitting: Zoom is slow (keep waiting), or it
        // re-rendered an empty password box after rejecting it. The empty box
        // is the rejection tell; never type the password a second time.
        if (passwordVisible && (await passwordInput.inputValue().catch(() => "")) === "") {
          refusedDigest = digestOf(email, password);
          return false;
        }
      } else if (passwordVisible) {
        // One form (email and password together) or the second step of two.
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
        // The first step of a two-step form: the email alone, then Next. The
        // Enter goes again on a later tick when Zoom re-rendered under the
        // first one, rather than idling to the deadline on a filled field.
        if ((await emailInput.inputValue().catch(() => "")).trim() !== email) {
          await emailInput.fill(email, { timeout: 2000 });
        }
        if (!emailSubmitted) {
          await emailInput.press("Enter", { timeout: 2000 });
          emailSubmitted = true;
        }
      }
    } catch {
      // Fills race Zoom's own re-renders and redirects; the next tick re-classifies.
    }

    await sleep(1000, signal);
  }
  return false;
}

type MicrosoftPageResult = "clicked_tile" | "clicked_yes" | "waiting" | "needs_person";

/**
 * One look at a Microsoft sign-in page in a Zoom sign-in: pick this account's
 * row on "Pick an account", answer "Stay signed in?" Yes, wait out redirects.
 * A password, a code or a phone prompt needs a person. Never types anything.
 */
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
    // A click raced Microsoft's own redirect; the next tick looks again.
  }
  return "waiting";
}
