import type { Page } from "playwright";
import { sleep } from "./worker/async.js";
import type { BotAccount } from "./profile.js";
import { isMicrosoftLoginUrl, microsoftAccountTile, noteMicrosoftPasswordRefused } from "./microsoftLogin.js";
import { PROVIDER, SIGN_IN_URL, type CodeMethod, type PageSnapshot, type Progress, type Step } from "./signInSteps.js";
import { generateTotp, isTotpKey } from "./totp.js";

/**
 * Drives a Connect sign-in from the email and password an admin typed into the
 * app, so the live browser is only shown when the provider asks for something
 * a person has to do there (a captcha, SSO, a security key).
 *
 * The browser is the same headful Chromium on Xvfb a manual Connect uses, so
 * handing over is free: the driver stops typing, the app shows the noVNC pane,
 * and the driver keeps watching so the sign-in still finishes by itself when
 * the person is done.
 *
 * The rules of `join/meetSignInWall.ts` hold here too: steps come from host,
 * path and which inputs are on screen (`signInSteps.ts`), credentials are typed
 * only on the vendor's own HTTPS sign-in host (checked again right before each
 * fill), never logged, and each one at most once per attempt: a re-shown form
 * ends the attempt with `wrong_password` instead of a retry into a lockout. A
 * new attempt only starts from a person pressing Connect again.
 */

export interface Credentials {
  email?: string;
  password?: string;
  /** The account's authenticator setup key (base32 or an otpauth:// URI), so the bot answers its own 2FA. */
  totpSecret?: string;
  /**
   * For a Zoom account that signs in with Microsoft: the Microsoft account's
   * own password and 2FA key (the Teams account's, when it is the same
   * address). Typed only on Microsoft's sign-in pages, exactly as Zoom's own
   * are typed only on Zoom's; the Zoom password is never sent to Microsoft.
   */
  microsoft?: { password?: string; totpSecret?: string };
}

export type DriverState =
  | { phase: "working"; step: "opening" | "email" | "password" | "code" | "finishing" }
  | { phase: "code"; method: CodeMethod; destination?: string; error?: "wrong_code" }
  | { phase: "approve"; number?: string }
  | { phase: "browser"; reason: string }
  | { phase: "error"; error: "wrong_email" | "wrong_password" }
  | { phase: "signed_in" };

export interface DriverHooks {
  /** Ground truth once the page says done: does the browser hold a session? Null = can't tell yet. */
  confirm: () => Promise<boolean | null>;
  onDone: () => void;
}

const TICK_MS = 1000;
/** A page we don't recognise for this long is handed to a person. */
const STALL_MS = 25_000;
/** Microsoft's "Pick an account" row is clicked again only after this long, so a click that went nowhere can't spin. */
const CHOOSER_RECLICK_MS = 5_000;
/** At most this many clicks on that row per attempt: one, and one more in case the first landed before the row was live. */
const CHOOSER_MAX_CLICKS = 2;
/** Microsoft refused the Microsoft password the bot typed in a Zoom sign-in: the stored one, never the admin's Zoom password. */
const MICROSOFT_PASSWORD_REFUSED =
  "Microsoft didn't accept the saved Microsoft password for this account (the Teams account's). " +
  "Enter it in the browser below, and update it in Settings.";

const SIGN_IN_HOSTS: Record<BotAccount, (host: string) => boolean> = {
  google: (h) => h === "accounts.google.com",
  teams: (h) => h === "login.microsoftonline.com" || h === "login.live.com" || h === "login.microsoft.com",
  zoom: (h) => h === "zoom.us" || h.endsWith(".zoom.us"),
};

/** Whether credentials may be typed on this URL: the vendor's own sign-in host, over HTTPS. */
export function mayTypeOn(account: BotAccount, value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && SIGN_IN_HOSTS[account](url.hostname.toLowerCase());
  } catch {
    return false;
  }
}

export class SignInDriver {
  state: DriverState = { phase: "working", step: "opening" };
  private creds: Credentials;
  private progress: Progress = { emailSent: false, passwordSent: false, codeSent: false };
  // A Zoom account that signs in with Microsoft fills a second set of forms on
  // Microsoft's pages; each set keeps its own "already typed" record, so the
  // Zoom email going in does not read as Microsoft's having been refused.
  private msProgress: Progress = { emailSent: false, passwordSent: false, codeSent: false };
  private chooserClickedAt = 0;
  private chooserClicks = 0;
  private pendingCode: string | null = null;
  private lastCode: { method: CodeMethod; destination?: string } = { method: "unknown" };
  // The bot answers an authenticator challenge itself, but only ONCE per
  // attempt: a TOTP that is refused (clock skew, a stale key) must fall to the
  // person typing a code, never retry a generated one into a 2FA lockout.
  private totpTried = false;
  // Whether the last code the bot submitted was one it generated, so a refusal
  // of it is reported as "try again", not "your code was wrong".
  private autoCodeWasLast = false;
  // The method chooser is clicked once per attempt, not every tick.
  private pickTried = false;
  // Whether a usable 2FA key is held, computed once per attempt, not re-parsed every tick.
  private hasTotp = false;
  private navigating = false;
  private stopped = false;
  private halted = false;
  private generation = 0;
  private lastKey = "";
  private since = Date.now();
  private readonly abort = new AbortController();

  constructor(
    private readonly page: Page,
    private readonly account: BotAccount,
    creds: Credentials,
    private readonly hooks: DriverHooks,
  ) {
    this.creds = { ...creds };
  }

  /** Begin (or, with new credentials, begin again) from the provider's sign-in page. */
  async start(creds?: Credentials): Promise<void> {
    if (creds) this.creds = { ...creds };
    this.progress = { emailSent: false, passwordSent: false, codeSent: false };
    this.msProgress = { emailSent: false, passwordSent: false, codeSent: false };
    this.chooserClickedAt = 0;
    this.chooserClicks = 0;
    this.pendingCode = null;
    this.totpTried = false;
    this.autoCodeWasLast = false;
    this.pickTried = false;
    this.hasTotp = isUsableKey(this.creds.totpSecret);
    this.halted = false;
    this.state = { phase: "working", step: "opening" };
    const first = ++this.generation === 1;
    // No tick may read the page this attempt is navigating away from: the
    // old attempt's rejected form would read as this one's first step.
    this.navigating = true;
    try {
      await this.page.goto(SIGN_IN_URL[this.account], { waitUntil: "domcontentloaded" }).catch(() => {});
    } finally {
      this.navigating = false;
      this.since = Date.now();
    }
    if (first) void this.loop();
  }

  /** The code the person read off their phone or inbox; typed on the next tick. */
  submitCode(code: string): boolean {
    if (this.state.phase !== "code") return false;
    this.pendingCode = code;
    this.state = { phase: "working", step: "code" };
    return true;
  }

  stop(): void {
    this.stopped = true;
    this.creds = {};
    this.pendingCode = null;
    this.abort.abort();
  }

  private async loop(): Promise<void> {
    while (!this.stopped) {
      try {
        await this.tick();
      } catch {
        // Fills race the provider's own redirects; the next tick re-reads the page.
      }
      if (this.stopped) return;
      await sleep(TICK_MS, this.abort.signal).catch(() => {});
    }
  }

  private async snapshot(): Promise<PageSnapshot> {
    const { selectors } = PROVIDER[this.account];
    const visible = new Set<string>();
    await Promise.all(
      selectors.map(async (s) => {
        if (await this.page.locator(s).first().isVisible().catch(() => false)) visible.add(s);
      }),
    );
    const text = await this.page
      .evaluate(() => (document.body?.innerText ?? "").slice(0, 4000))
      .catch(() => "");
    return { url: this.page.url(), visible, text };
  }

  /**
   * Whether the tab is on Microsoft's sign-in pages in a Zoom sign-in, where
   * the Microsoft account's own credentials (never Zoom's) apply.
   */
  private onMicrosoft(url: string): boolean {
    return this.account === "zoom" && isMicrosoftLoginUrl(url);
  }

  /** The "already typed" record for the form family this URL belongs to. */
  private progressFor(url: string): Progress {
    return this.onMicrosoft(url) ? this.msProgress : this.progress;
  }

  /** The password, 2FA key and typing rule for the form on this URL. */
  private secretsFor(url: string): { password?: string; totpSecret?: string; mayType: boolean } {
    if (this.onMicrosoft(url)) {
      return { ...this.creds.microsoft, mayType: true };
    }
    return { password: this.creds.password, totpSecret: this.creds.totpSecret, mayType: mayTypeOn(this.account, url) };
  }

  private async tick(): Promise<void> {
    if (this.navigating) return;
    const snap = await this.snapshot();
    const hasTotp = this.onMicrosoft(snap.url) ? isUsableKey(this.creds.microsoft?.totpSecret) : this.hasTotp;
    const step = PROVIDER[this.account].classify(snap, this.progressFor(snap.url), { hasTotp });
    const key = `${step.kind}:${snap.url.split("?")[0]}`;
    if (key !== this.lastKey) {
      this.lastKey = key;
      this.since = Date.now();
    }
    await this.act(step);
  }

  private async act(step: Step): Promise<void> {
    switch (step.kind) {
      case "done": {
        const ok = await this.hooks.confirm();
        if (ok) {
          this.state = { phase: "signed_in" };
          this.stopped = true;
          this.creds = {};
          this.hooks.onDone();
          return;
        }
        if (this.state.phase !== "browser") this.state = { phase: "working", step: "finishing" };
        return this.stall();
      }
      case "error":
        if (step.error === "wrong_code") {
          this.progressFor(this.page.url()).codeSent = false;
          // A refused code the BOT generated is not the person's mistake: a
          // stale authenticator key or clock skew, or a gamble on an ambiguous
          // field that was really an SMS. Drop to a clean prompt without the
          // red "that code didn't work" about input they never gave.
          const error = this.autoCodeWasLast ? undefined : ("wrong_code" as const);
          this.autoCodeWasLast = false;
          this.state = { phase: "code", ...this.lastCode, ...(error ? { error } : {}) };
          return;
        }
        if (step.error === "wrong_password") this.noteRefusedMicrosoftPassword();
        if (step.error === "wrong_password" && this.onMicrosoft(this.page.url())) {
          // In a Zoom sign-in, the password Microsoft refused is the Microsoft
          // account's stored one, never anything typed for Zoom. "That
          // password didn't work" under the Zoom form would send the admin to
          // retype a password that never reached Microsoft, so the page goes
          // to them instead, saying whose password it was.
          this.halted = true;
          this.creds = {};
          this.state = { phase: "browser", reason: MICROSOFT_PASSWORD_REFUSED };
          return;
        }
        this.halted = true;
        this.creds = {};
        this.state = { phase: "error", error: step.error };
        return;
      case "human":
        this.state = { phase: "browser", reason: step.reason };
        return;
      case "approve":
        this.state = { phase: "approve", number: step.number };
        return;
      case "code": {
        // An authenticator code the bot can compute itself: fill it once, no
        // person involved. Only on the vendor's host, only once per attempt.
        // Holding a 2FA key is the signal this account's second factor is an
        // authenticator app, so try a generated code on any code box the
        // provider shows (Google's /challenge/totp, Microsoft's one `otc`
        // field, Zoom's). The one case we skip is a code we KNOW was texted
        // (method "sms"): our TOTP would always be wrong there, so it goes
        // straight to the person. A wrong guess anywhere else just drops to the
        // person typing the real code, so it can never lock the account.
        const url = this.page.url();
        const progress = this.progressFor(url);
        const { totpSecret, mayType } = this.secretsFor(url);
        const canTryTotp = isUsableKey(totpSecret) && step.method !== "sms";
        if (canTryTotp && !this.totpTried && !this.pendingCode && mayType) {
          const code = generateTotp(totpSecret!);
          this.totpTried = true;
          if (code) {
            this.autoCodeWasLast = true;
            await this.submitInto(step.input, code);
            progress.codeSent = true;
            this.state = { phase: "working", step: "code" };
            return;
          }
        }
        if (this.pendingCode && mayType) {
          const code = this.pendingCode;
          this.pendingCode = null;
          this.autoCodeWasLast = false;
          await this.submitInto(step.input, code);
          progress.codeSent = true;
          this.state = { phase: "working", step: "code" };
          return;
        }
        if (this.state.phase === "working" && this.state.step === "code" && progress.codeSent) return this.stall();
        const keepError = this.state.phase === "code" && this.state.error ? { error: this.state.error } : {};
        this.lastCode = { method: step.method, destination: step.destination };
        this.state = { phase: "code", ...this.lastCode, ...keepError };
        return;
      }
      case "pick":
        // A method chooser the classifier told us to resolve ourselves (it only
        // does so when the chosen method is one we can answer). Click once: a
        // navigation moves us on, and if the option isn't there the stall
        // watchdog hands the page to a person rather than clicking in a loop.
        this.state = { phase: "working", step: "code" };
        if (this.pickTried) return this.stall();
        this.pickTried = true;
        await this.page.locator(step.selector).first().click({ timeout: 2000 });
        return;
      case "identifier": {
        if (this.halted) return;
        if (!this.creds.email) {
          this.state = { phase: "browser", reason: "Sign in to the account in the browser below." };
          return;
        }
        const url = this.page.url();
        const progress = this.progressFor(url);
        if (progress.emailSent) return this.stall();
        if (!this.secretsFor(url).mayType) return;
        await this.type(step.input, this.creds.email);
        progress.emailSent = true;
        this.state = { phase: "working", step: "email" };
        return;
      }
      case "password": {
        if (this.halted) return;
        const url = this.page.url();
        const { password, mayType } = this.secretsFor(url);
        if (!password) {
          this.state = {
            phase: "browser",
            reason: this.onMicrosoft(url)
              ? "Microsoft wants this account's password. Enter it in the browser below."
              : "Enter the password in the browser below.",
          };
          return;
        }
        const progress = this.progressFor(url);
        if (progress.passwordSent) return this.stall();
        if (!mayType) return;
        await this.type(step.input, password);
        progress.passwordSent = true;
        this.state = { phase: "working", step: "password" };
        return;
      }
      case "click":
        await this.page.locator(step.button).first().click({ timeout: 2000 });
        return;
      case "chooser": {
        const email = this.creds.email?.toLowerCase();
        if (step.provider === "microsoft") {
          // "Pick an account": this account's own row, by the address it
          // carries. Clicked once, and once more if the page is still here a
          // few seconds later. A click that went nowhere then ends at the
          // stall watchdog, and once the page is a person's the row is theirs:
          // the bot never clicks under their cursor or takes the phase back.
          const tile = email ? this.page.locator(microsoftAccountTile(email)).first() : null;
          if (tile && (await tile.isVisible().catch(() => false))) {
            if (this.state.phase === "browser") return;
            if (this.chooserClicks >= CHOOSER_MAX_CLICKS || Date.now() - this.chooserClickedAt < CHOOSER_RECLICK_MS) {
              return this.stall();
            }
            this.chooserClicks++;
            this.chooserClickedAt = Date.now();
            this.state = { phase: "working", step: "finishing" };
            await tile.click({ timeout: 2000 });
            return;
          }
          this.state = { phase: "browser", reason: "Microsoft wants you to pick an account. Finish it in the browser below." };
          return;
        }
        const row = email ? this.page.locator(`[data-identifier="${cssString(email)}"]`).first() : null;
        if (row && (await row.isVisible().catch(() => false))) {
          await row.click({ timeout: 2000 });
          return;
        }
        this.state = { phase: "browser", reason: "Google wants you to pick an account. Finish it in the browser below." };
        return;
      }
      case "wait":
        return this.stall();
    }
  }

  /**
   * Remember a Microsoft password Microsoft refused, so no later attempt
   * types it again until it changes (microsoftLogin.ts). For Teams that is
   * the account's own password; for Zoom, the Microsoft account's, and only
   * when it was refused on Microsoft's page.
   */
  private noteRefusedMicrosoftPassword(): void {
    const email = this.creds.email;
    const password =
      this.account === "teams"
        ? this.creds.password
        : this.onMicrosoft(this.page.url())
          ? this.creds.microsoft?.password
          : undefined;
    if (email && password) noteMicrosoftPasswordRefused(email, password);
  }

  /** Nothing moved for too long: show the person the page instead of spinning. */
  private stall(): void {
    if (this.state.phase === "browser" || this.state.phase === "error") return;
    if (Date.now() - this.since > STALL_MS) {
      this.state = {
        phase: "browser",
        reason: "This is taking longer than usual. Check the browser below and finish the sign-in there.",
      };
    }
  }

  /** Fill, verify something landed, then submit: a missed fill must not spend the attempt. */
  private async type(selector: string, value: string): Promise<void> {
    await this.submitInto(selector, value);
  }

  /** Put a value into a field and submit it. Throws if the fill didn't land. */
  private async submitInto(selector: string, value: string): Promise<void> {
    const input = this.page.locator(selector).first();
    await input.fill(value, { timeout: 2000 });
    if ((await input.inputValue().catch(() => "")).length === 0) throw new Error("fill did not land");
    await input.press("Enter", { timeout: 2000 });
  }
}

/**
 * Whether the sign-in now waits on a person: the page handed over, a refusal,
 * a phone to approve on, or a code to read off one. An unattended run has
 * nobody for any of these, so it ends instead of waiting out its deadline.
 */
export function waitsOnPerson(state: DriverState): boolean {
  return state.phase === "browser" || state.phase === "error" || state.phase === "approve" || state.phase === "code";
}

function isUsableKey(secret: string | undefined): boolean {
  return !!secret && isTotpKey(secret);
}

function cssString(value: string): string {
  return value.replace(/["\\]/g, "\\$&");
}
