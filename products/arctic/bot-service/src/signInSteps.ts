import type { BotAccount } from "./profile.js";
import { MICROSOFT, MICROSOFT_LOGIN_HOSTS } from "./microsoftLogin.js";
import { classifyZoomSignInStep } from "./worker/join/zoomSignIn.js";

export { MICROSOFT };

/**
 * Where a sign-in stands, from one snapshot of the page. Classified by host, path and which inputs are on
 * screen, never by wording; a page we do not understand goes to a person rather than a guess.
 */

export interface PageSnapshot {
  url: string;
  visible: ReadonlySet<string>;
  /** Clamped, and read only for a masked phone or a match number. */
  text: string;
}

/** So a form shown again reads as a rejection. */
export interface Progress {
  emailSent: boolean;
  passwordSent: boolean;
  codeSent: boolean;
}

/** `hasTotp`: a setup key is configured, so the bot can answer an authenticator challenge (totp.ts). */
export interface Caps {
  hasTotp?: boolean;
}

export type CodeMethod = "sms" | "authenticator" | "email" | "unknown";

export type Step =
  | { kind: "identifier"; input: string }
  | { kind: "password"; input: string }
  | { kind: "code"; input: string; method: CodeMethod; destination?: string }
  | { kind: "approve"; number?: string }
  /** Google's "confirm it's you", Microsoft's "Stay signed in?". */
  | { kind: "click"; button: string }
  /** Pick the row for this email, if it is there. */
  | { kind: "chooser"; provider: "google" | "microsoft" }
  | { kind: "pick"; selector: string; reason: string }
  /** Off the sign-in pages, or on a page only a signed-in account sees. The driver confirms with cookies. */
  | { kind: "done" }
  | { kind: "error"; error: "wrong_email" | "wrong_password" | "wrong_code" }
  | { kind: "human"; reason: string }
  | { kind: "wait" };

export const SIGN_IN_URL: Record<BotAccount, string> = {
  google: "https://accounts.google.com/ServiceLogin?continue=https%3A%2F%2Fmyaccount.google.com%2F",
  zoom: "https://zoom.us/signin",
  // Teams' own web client, not the bare login page: it leaves its own state in the profile beside Entra's
  // cookie.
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
  // Google has shipped this field both as type="email" and as type="text", so both are matched.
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
  // Google shows these only to a signed-in account.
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
      // Matched by where the option leads (the TOTP challenge) and its data hooks, never by wording.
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

function isMicrosoftHop(host: string): boolean {
  return host.endsWith(".microsoft.com") || host.endsWith(".microsoftonline.com") || host.endsWith(".live.com");
}

export function classifyMicrosoft(snap: PageSnapshot, p: Progress, _caps: Caps = {}): Step {
  const url = parse(snap.url);
  if (!url || url.protocol === "about:" || url.protocol === "chrome:") return { kind: "wait" };
  const host = url.hostname.toLowerCase();
  if (isTeamsHost(host)) return { kind: "done" };
  if (!MICROSOFT_LOGIN_HOSTS.has(host)) {
    // Teams passes through microsoft.com hosts; only a non-Microsoft host is somebody else's sign-in page.
    if (isMicrosoftHop(host)) return { kind: "wait" };
    return { kind: "human", reason: SSO_REASON };
  }
  return classifyMicrosoftLoginPage(snap, p, url);
}

/** The caller checked the host. */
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
  // The driver clicks this account's own row when listed, and shows a person the page when not.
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
  // A Zoom account that signs in with Microsoft leaves zoom.us for Microsoft's pages and comes back. They are
  // driven as Teams' are, not handed to a person.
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
  zoom: { selectors: [...Object.values(ZOOM), ...Object.values(MICROSOFT)], classify: classifyZoom },
};

/** For the prompt: "•••• 42", "j•••@example.com". */
export function maskedDestination(text: string): string | undefined {
  const phone = text.match(/(?:\+\d{1,3}[\s-]*)?(?:[•*·]{2,}[\s-]*)+\d{2,4}/);
  if (phone) return phone[0].replace(/\s+/g, " ").trim();
  const mail = text.match(/[\w.+-]*[•*·]{2,}[\w.+-]*@[\w.-]+\.[a-z]{2,}/i);
  return mail?.[0];
}

/** A line that is only one or two digits: the number a phone prompt asks the person to tap. */
export function matchNumber(text: string): string | undefined {
  for (const line of text.split(/\n+/)) {
    const t = line.trim();
    if (/^\d{1,2}$/.test(t)) return t;
  }
  return undefined;
}
