import type { Page } from "playwright";
import { sleep } from "./worker/async.js";
import type { BotAccount } from "./profile.js";
import { isMicrosoftLoginUrl, microsoftAccountTile, noteMicrosoftPasswordRefused } from "./microsoftLogin.js";
import { PROVIDER, SIGN_IN_URL, type CodeMethod, type PageSnapshot, type Progress, type Step } from "./signInSteps.js";
import { generateTotp, isTotpKey } from "./totp.js";

/**
 * Types the email and password an admin gave the app, and hands the live browser over only for what a person
 * must do (a captcha, SSO, a security key).
 * The rules of `join/meetSignInWall.ts` hold: credentials are typed only on the vendor's own HTTPS sign-in
 * host, checked again right before each fill, never logged, and each at most once per attempt. A form shown
 * again ends the attempt with `wrong_password`, never a retry into a lockout.
 */

export interface Credentials {
  email?: string;
  password?: string;
  totpSecret?: string;
  /**
   * For a Zoom account that signs in with Microsoft: typed only on Microsoft's pages. The Zoom password is never
   * sent to Microsoft.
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
  /** Whether the browser holds a session. Null: cannot tell yet. */
  confirm: () => Promise<boolean | null>;
  onDone: () => void;
}

const TICK_MS = 1000;
const STALL_MS = 25_000;
/** So a click that went nowhere cannot spin. */
const CHOOSER_RECLICK_MS = 5_000;
/** One, and one more in case the first landed before the row was live. */
const CHOOSER_MAX_CLICKS = 2;
/** The stored Microsoft password was refused, never the admin's Zoom password. */
const MICROSOFT_PASSWORD_REFUSED =
  "Microsoft didn't accept the saved Microsoft password for this account (the Teams account's). " +
  "Enter it in the browser below, and update it in Settings.";

const SIGN_IN_HOSTS: Record<BotAccount, (host: string) => boolean> = {
  google: (h) => h === "accounts.google.com",
  teams: (h) => h === "login.microsoftonline.com" || h === "login.live.com" || h === "login.microsoft.com",
  zoom: (h) => h === "zoom.us" || h.endsWith(".zoom.us"),
};

/** The vendor's own sign-in host, over HTTPS. */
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
  // Microsoft's pages keep their own "already typed" record, so the Zoom email going in does not read as
  // Microsoft's having been refused.
  private msProgress: Progress = { emailSent: false, passwordSent: false, codeSent: false };
  private chooserClickedAt = 0;
  private chooserClicks = 0;
  private pendingCode: string | null = null;
  private lastCode: { method: CodeMethod; destination?: string } = { method: "unknown" };
  // Once per attempt: a refused TOTP (clock skew, an old key) goes to a person, never a retry into a 2FA
  // lockout.
  private totpTried = false;
  // So a refusal of a code the bot generated never says "your code was wrong".
  private autoCodeWasLast = false;
  private pickTried = false;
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
    // No tick may read the page this attempt is leaving: the old attempt's rejected form would read as this one's
    // first step.
    this.navigating = true;
    try {
      await this.page.goto(SIGN_IN_URL[this.account], { waitUntil: "domcontentloaded" }).catch(() => {});
    } finally {
      this.navigating = false;
      this.since = Date.now();
    }
    if (first) void this.loop();
  }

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
        // Fills race the provider's own redirects; the next tick reads the page again.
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

  /** Microsoft's sign-in pages in a Zoom sign-in, where the Microsoft account's credentials apply, never Zoom's. */
  private onMicrosoft(url: string): boolean {
    return this.account === "zoom" && isMicrosoftLoginUrl(url);
  }

  private progressFor(url: string): Progress {
    return this.onMicrosoft(url) ? this.msProgress : this.progress;
  }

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
          // A refused code the bot generated is not the person's mistake, so ask for a code without the "that code
          // didn't work" error.
          const error = this.autoCodeWasLast ? undefined : ("wrong_code" as const);
          this.autoCodeWasLast = false;
          this.state = { phase: "code", ...this.lastCode, ...(error ? { error } : {}) };
          return;
        }
        if (step.error === "wrong_password") this.noteRefusedMicrosoftPassword();
        if (step.error === "wrong_password" && this.onMicrosoft(this.page.url())) {
          // Microsoft refused its own stored password, not anything typed for Zoom: hand over the page and say whose
          // password it was.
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
        // Tries the stored 2FA key on any code box the provider shows, once per attempt and only on the vendor's host.
        // Never on a code we know was texted (method "sms"), where it would always be wrong.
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
        // Click once; if the option is not there, the stall watchdog hands the page to a person.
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
          // This account's own row, by address. Once the page is a person's, the bot never clicks under their cursor or
          // takes the phase back.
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
   * So no later attempt types it again until it changes (microsoftLogin.ts). For Zoom, only when Microsoft's
   * page refused it.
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

  private stall(): void {
    if (this.state.phase === "browser" || this.state.phase === "error") return;
    if (Date.now() - this.since > STALL_MS) {
      this.state = {
        phase: "browser",
        reason: "This is taking longer than usual. Check the browser below and finish the sign-in there.",
      };
    }
  }

  /** Check that something landed before submitting: a missed fill must not spend the attempt. */
  private async type(selector: string, value: string): Promise<void> {
    await this.submitInto(selector, value);
  }

  private async submitInto(selector: string, value: string): Promise<void> {
    const input = this.page.locator(selector).first();
    await input.fill(value, { timeout: 2000 });
    if ((await input.inputValue().catch(() => "")).length === 0) throw new Error("fill did not land");
    await input.press("Enter", { timeout: 2000 });
  }
}

/** An unattended run ends on any of these instead of waiting out its deadline. */
export function waitsOnPerson(state: DriverState): boolean {
  return state.phase === "browser" || state.phase === "error" || state.phase === "approve" || state.phase === "code";
}

function isUsableKey(secret: string | undefined): boolean {
  return !!secret && isTotpKey(secret);
}

function cssString(value: string): string {
  return value.replace(/["\\]/g, "\\$&");
}
