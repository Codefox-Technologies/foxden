import type { BotAccount } from "./profile.js";
import { MICROSOFT, MICROSOFT_LOGIN_HOSTS } from "./microsoftLogin.js";
import { classifyZoomSignInStep } from "./worker/join/zoomSignIn.js";

export { MICROSOFT };

/**
 * Where a Connect sign-in stands, read from one snapshot of the live page.
 *
 * Pure on purpose: the driver (`connectDriver.ts`) takes the snapshot and acts
 * on the answer, so every decision about Google's, Microsoft's and Zoom's
 * sign-in pages is testable without a browser. Same discipline as
 * `join/meetSignInWall.ts`: classify by host, path and which inputs are on
 * screen, never by wording, and when a page is not understood, hand it to a
 * person in the live browser rather than guess.
 */

/** One look at the page: its URL, which of the provider's selectors are visible, and its text. */
export interface PageSnapshot {
  url: string;
  visible: ReadonlySet<string>;
  /** `document.body.innerText`, clamped. Only ever mined for a masked phone or a match number. */
  text: string;
}

/** What has already been typed on this attempt, so a re-shown form reads as a rejection. */
export interface Progress {
  emailSent: boolean;
  passwordSent: boolean;
  codeSent: boolean;
}

/**
 * What the driver can do without a person, so the classifier can route a
 * choose-your-method page to the one method we can answer. `hasTotp` is set
 * when the account has an authenticator setup key configured (the bot computes
 * the code itself, see totp.ts); without it, such a page still goes to a human.
 */
export interface Caps {
  hasTotp?: boolean;
}

export type CodeMethod = "sms" | "authenticator" | "email" | "unknown";

export type Step =
  | { kind: "identifier"; input: string }
  | { kind: "password"; input: string }
  | { kind: "code"; input: string; method: CodeMethod; destination?: string }
  | { kind: "approve"; number?: string }
  /** A button that only moves the flow on: Google's "confirm it's you", Microsoft's "Stay signed in? Yes". */
  | { kind: "click"; button: string }
  /** An account chooser (Google's, or Microsoft's "Pick an account"): pick the row for this email, if it is there. */
  | { kind: "chooser"; provider: "google" | "microsoft" }
  /** A verification-method chooser: click the option that leads to a code we can generate. */
  | { kind: "pick"; selector: string; reason: string }
  /** Off the sign-in pages, or on an interstitial that only shows once signed in. The driver confirms with cookies. */
  | { kind: "done" }
  | { kind: "error"; error: "wrong_email" | "wrong_password" | "wrong_code" }
  | { kind: "human"; reason: string }
  | { kind: "wait" };

export const SIGN_IN_URL: Record<BotAccount, string> = {
  google: "https://accounts.google.com/ServiceLogin?continue=https%3A%2F%2Fmyaccount.google.com%2F",
  zoom: "https://zoom.us/signin",
  // Teams' own web client, not the bare login page: the sign-in lands in Teams,
  // which leaves the client's own state in the profile alongside Entra's cookie.
  teams: "https://teams.microsoft.com/v2/",
};

const SSO_REASON = "This account signs in through your organization's own sign-in page (SSO). Finish it in the browser below.";

function parse(url: string): URL | null {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

export const GOOGLE = {
  // Google's identifier field is `<input type="text" name="identifier"
  // id="identifierId">` since November 2026; it was `type="email"` before.
  // Matching only the old type left every unattended re-auth stalled on the
  // first page. Both are kept so either version of the page is driven.
  email: '#identifierId, input[name="identifier"], input[type="email"]',
  password: 'input[type="password"]',
  code: 'input[name="totpPin"], input[name="idvPin"], input[autocomplete="one-time-code"], input[type="tel"]',
  invalid: 'input[aria-invalid="true"]',
  captcha: 'iframe[src*="recaptcha"], #captchaimg',
  next: 'button:has-text("Next"), #identifierNext button, #passwordNext button',
} as const;

export function classifyGoogle(snap: PageSnapshot, p: Progress, caps: Caps = {}): Step {
  const url = parse(snap.url);
  if (!url || url.protocol === "about:" || url.protocol === "chrome:") return { kind: "wait" };
  const host = url.hostname.toLowerCase();
  if (host !== "accounts.google.com") {
    if (host === "google.com" || host.endsWith(".google.com")) return { kind: "done" };
    return { kind: "human", reason: SSO_REASON };
  }
  const path = url.pathname;
  const has = (s: string) => snap.visible.has(s);

  if (/\/signin\/(?:v\d\/)?rejected|\/v3\/signin\/rejected/.test(path)) {
    return {
      kind: "human",
      reason: "Google stopped the automatic sign-in for this account. Finish it in the browser below.",
    };
  }
  if (has(GOOGLE.captcha)) return { kind: "human", reason: "Google wants a captcha solved. Finish it in the browser below." };
  // Interstitials Google only shows a signed-in account ("simplify your sign-in", passkey offers).
  if (path.includes("/speedbump")) return { kind: "done" };
  if (path.includes("accountchooser")) return { kind: "chooser", provider: "google" };
  if (path.includes("/confirmidentifier")) return { kind: "click", button: GOOGLE.next };

  if (path.includes("/challenge/pwd") || (has(GOOGLE.password) && !path.includes("/challenge/"))) {
    if (p.passwordSent && has(GOOGLE.invalid)) return { kind: "error", error: "wrong_password" };
    return has(GOOGLE.password) ? { kind: "password", input: GOOGLE.password } : { kind: "wait" };
  }
  if (path.includes("/challenge/")) {
    if (/\/challenge\/(?:az|dp|ipe)\b/.test(path)) return { kind: "approve", number: matchNumber(snap.text) };
    if (has(GOOGLE.code)) {
      if (p.codeSent && has(GOOGLE.invalid)) return { kind: "error", error: "wrong_code" };
      const method: CodeMethod = path.includes("/challenge/totp")
        ? "authenticator"
        : path.includes("/challenge/ipp")
          ? "sms"
          : "unknown";
      return { kind: "code", input: GOOGLE.code, method, destination: maskedDestination(snap.text) };
    }
    if (path.includes("/challenge/selection")) {
      // When we can generate the authenticator code ourselves, take that option
      // rather than stalling to a person. Matched by where the option leads
      // (the TOTP challenge) and its stable data hooks, never by wording.
      if (caps.hasTotp) {
        return {
          kind: "pick",
          selector: 'a[href*="challenge/totp"], [data-challengetype="6"], [data-sendmethod="TOTP"]',
          reason: "picking the authenticator option",
        };
      }
      return { kind: "human", reason: "Google wants you to pick how to verify. Finish it in the browser below." };
    }
    if (path.includes("/challenge/sk") || path.includes("/challenge/pk")) {
      return { kind: "human", reason: "This account uses a security key or passkey. Finish it in the browser below." };
    }
    return { kind: "human", reason: "Google asked for a check we can't answer from here. Finish it in the browser below." };
  }
  if (has(GOOGLE.email)) {
    if (p.emailSent && has(GOOGLE.invalid)) return { kind: "error", error: "wrong_email" };
    return { kind: "identifier", input: GOOGLE.email };
  }
  return { kind: "wait" };
}

function isTeamsHost(host: string): boolean {
  return (
    host === "teams.microsoft.com" ||
    host.endsWith(".teams.microsoft.com") ||
    host === "teams.cloud.microsoft" ||
    host === "teams.live.com"
  );
}

/** Microsoft's redirect hops between its own pages: never a sign-in, never somebody else's. */
function isMicrosoftHop(host: string): boolean {
  return host.endsWith(".microsoft.com") || host.endsWith(".microsoftonline.com") || host.endsWith(".live.com");
}

export function classifyMicrosoft(snap: PageSnapshot, p: Progress, _caps: Caps = {}): Step {
  const url = parse(snap.url);
  if (!url || url.protocol === "about:" || url.protocol === "chrome:") return { kind: "wait" };
  const host = url.hostname.toLowerCase();
  if (isTeamsHost(host)) return { kind: "done" };
  if (!MICROSOFT_LOGIN_HOSTS.has(host)) {
    // Teams' own redirect hops pass through microsoft.com hosts; only a
    // non-Microsoft host is somebody else's sign-in page.
    if (isMicrosoftHop(host)) return { kind: "wait" };
    return { kind: "human", reason: SSO_REASON };
  }
  return classifyMicrosoftLoginPage(snap, p, url);
}

/** One of Microsoft's own sign-in pages (the caller checked the host). */
function classifyMicrosoftLoginPage(snap: PageSnapshot, p: Progress, url: URL): Step {
  const has = (s: string) => snap.visible.has(s);

  if (has(MICROSOFT.number)) return { kind: "approve", number: matchNumber(snap.text) };
  if (has(MICROSOFT.code)) {
    if (p.codeSent && has(MICROSOFT.codeError)) return { kind: "error", error: "wrong_code" };
    return { kind: "code", input: MICROSOFT.code, method: "unknown", destination: maskedDestination(snap.text) };
  }
  if (has(MICROSOFT.approve)) return { kind: "approve" };
  if (has(MICROSOFT.kmsi) || url.pathname.toLowerCase().includes("/kmsi")) {
    return { kind: "click", button: MICROSOFT.yes };
  }
  if (has(MICROSOFT.password)) {
    if (p.passwordSent && has(MICROSOFT.passwordError)) return { kind: "error", error: "wrong_password" };
    return { kind: "password", input: MICROSOFT.password };
  }
  if (has(MICROSOFT.email)) {
    if (p.emailSent && has(MICROSOFT.emailError)) return { kind: "error", error: "wrong_email" };
    return { kind: "identifier", input: MICROSOFT.email };
  }
  // "Pick an account": the driver clicks this account's own row when it is
  // listed, and shows a person the page when it is not.
  if (has(MICROSOFT.picker)) return { kind: "chooser", provider: "microsoft" };
  return { kind: "wait" };
}

export const ZOOM = {
  email: '#email, input[name="email"], input[type="email"]',
  password: '#password, input[name="password"], input[type="password"]',
  code: 'input[autocomplete="one-time-code"], input[name="code"], input[name="verifyCode"]',
  error: '[role="alert"], .zm-alert, .error-message',
  captcha: 'iframe[src*="recaptcha"], iframe[src*="hcaptcha"]',
} as const;

export function classifyZoom(snap: PageSnapshot, p: Progress, _caps: Caps = {}): Step {
  const url = parse(snap.url);
  if (!url || url.protocol === "about:" || url.protocol === "chrome:") return { kind: "wait" };
  // A Zoom account that signs in with Microsoft ("Sign in with Microsoft", or
  // an SSO Entra answers) leaves zoom.us for Microsoft's own pages and comes
  // back. Those pages are driven exactly as Teams' are; they are not
  // somebody else's sign-in, and handing them to a person is what kept the
  // notetaker's Zoom sign-in waiting on "Pick an account" for good.
  const host = url.hostname.toLowerCase();
  if (url.protocol === "https:" && MICROSOFT_LOGIN_HOSTS.has(host)) return classifyMicrosoftLoginPage(snap, p, url);
  if (url.protocol === "https:" && isMicrosoftHop(host)) return { kind: "wait" };
  const where = classifyZoomSignInStep(snap.url);
  if (where === "zoom") return { kind: "done" };
  if (where === "foreign") return { kind: "human", reason: SSO_REASON };
  const has = (s: string) => snap.visible.has(s);

  if (has(ZOOM.captcha)) return { kind: "human", reason: "Zoom wants a captcha solved. Finish it in the browser below." };
  if (has(ZOOM.code)) {
    if (p.codeSent && has(ZOOM.error)) return { kind: "error", error: "wrong_code" };
    return { kind: "code", input: ZOOM.code, method: "email", destination: maskedDestination(snap.text) };
  }
  if (has(ZOOM.password)) {
    if (p.passwordSent && has(ZOOM.error)) return { kind: "error", error: "wrong_password" };
    return { kind: "password", input: ZOOM.password };
  }
  if (has(ZOOM.email)) {
    if (p.emailSent && has(ZOOM.error)) return { kind: "error", error: "wrong_email" };
    return { kind: "identifier", input: ZOOM.email };
  }
  return { kind: "wait" };
}

export const PROVIDER: Record<
  BotAccount,
  { selectors: readonly string[]; classify: (snap: PageSnapshot, p: Progress, caps?: Caps) => Step }
> = {
  google: { selectors: Object.values(GOOGLE), classify: classifyGoogle },
  teams: { selectors: Object.values(MICROSOFT), classify: classifyMicrosoft },
  // Zoom's own selectors and Microsoft's, for an account that signs in with Microsoft.
  zoom: { selectors: [...Object.values(ZOOM), ...Object.values(MICROSOFT)], classify: classifyZoom },
};

/** The masked phone or address a code went to ("•••• 42", "j•••@example.com"), for the prompt. */
export function maskedDestination(text: string): string | undefined {
  const phone = text.match(/(?:\+\d{1,3}[\s-]*)?(?:[•*·]{2,}[\s-]*)+\d{2,4}/);
  if (phone) return phone[0].replace(/\s+/g, " ").trim();
  const mail = text.match(/[\w.+-]*[•*·]{2,}[\w.+-]*@[\w.-]+\.[a-z]{2,}/i);
  return mail?.[0];
}

/** The number a phone prompt asks the person to tap: a line that is only one or two digits. */
export function matchNumber(text: string): string | undefined {
  for (const line of text.split(/\n+/)) {
    const t = line.trim();
    if (/^\d{1,2}$/.test(t)) return t;
  }
  return undefined;
}
