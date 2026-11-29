import { describe, expect, it, vi } from "vitest";
import type { Page } from "playwright";
import { SignInDriver, mayTypeOn, waitsOnPerson, type DriverState } from "./connectDriver.js";
import { GOOGLE, ZOOM } from "./signInSteps.js";
import {
  MICROSOFT,
  microsoftAccountTile,
  microsoftPasswordRefused,
  resetMicrosoftPasswordRefusal,
} from "./microsoftLogin.js";

const TOTP_SECRET = "JBSWY3DPEHPK3PXP";
const TOTP = "https://accounts.google.com/v3/signin/challenge/totp";

/** A one-screen fake that shows a code field, submits a six-digit code to `done`, and otherwise stays put. */
function oneCodePage(startUrl: string, field: string, doneUrl: string) {
  let url = startUrl;
  let value = "";
  const typed: string[] = [];
  const page = {
    url: () => url,
    goto: async () => {
      url = startUrl;
    },
    evaluate: async () => "",
    locator: (selector: string) => ({
      first: () => ({
        isVisible: async () => selector.split(",").some((s) => field.includes(s.trim())) && url === startUrl,
        fill: async (v: string) => {
          value = v;
          typed.push(v);
        },
        inputValue: async () => value,
        press: async () => {
          if (/^\d{6}$/.test(value)) url = doneUrl;
          value = "";
        },
        click: async () => {},
      }),
    }),
  } as unknown as Page;
  return { page, typed };
}

/**
 * A scripted stand-in for Google's sign-in: each screen says which inputs are
 * visible, and what pressing Enter in one does next.
 */
interface Screen {
  url: string;
  visible: string[];
  onEnter?: (value: string) => string;
}

function fakeGoogle(screens: Record<string, Screen>, start: string) {
  let current = start;
  const typed: Array<{ selector: string; value: string }> = [];
  const values = new Map<string, string>();
  const page = {
    url: () => screens[current].url,
    goto: async () => {
      current = start;
    },
    evaluate: async () => "",
    locator: (selector: string) => ({
      first: () => ({
        isVisible: async () => screens[current].visible.includes(selector),
        fill: async (value: string) => {
          values.set(selector, value);
          typed.push({ selector, value });
        },
        inputValue: async () => values.get(selector) ?? "",
        press: async () => {
          const next = screens[current].onEnter?.(values.get(selector) ?? "");
          values.clear();
          if (next) current = next;
        },
        click: async () => {},
      }),
    }),
  } as unknown as Page;
  return { page, typed, go: (s: string) => (current = s) };
}

async function until(fn: () => boolean) {
  for (let i = 0; i < 200 && !fn(); i++) await vi.advanceTimersByTimeAsync(250);
}

const ID = "https://accounts.google.com/v3/signin/identifier";
const PWD = "https://accounts.google.com/v3/signin/challenge/pwd";

describe("SignInDriver", () => {
  it("types the email and the password, then finishes on a confirmed session", async () => {
    vi.useFakeTimers();
    const { page, typed } = fakeGoogle(
      {
        id: { url: ID, visible: [GOOGLE.email], onEnter: () => "pwd" },
        pwd: { url: PWD, visible: [GOOGLE.password], onEnter: (v) => (v === "s3cret" ? "home" : "bad") },
        bad: { url: PWD, visible: [GOOGLE.password, GOOGLE.invalid] },
        home: { url: "https://myaccount.google.com/", visible: [] },
      },
      "id",
    );
    const onDone = vi.fn();
    const d = new SignInDriver(page, "google", { email: "bot@x.com", password: "s3cret" }, {
      confirm: async () => true,
      onDone,
    });
    await d.start();
    await until(() => onDone.mock.calls.length > 0);
    expect(d.state).toEqual({ phase: "signed_in" });
    expect(typed.map((t) => t.value)).toEqual(["bot@x.com", "s3cret"]);
    d.stop();
    vi.useRealTimers();
  });

  it("types a rejected password once, then stops with wrong_password", async () => {
    vi.useFakeTimers();
    const { page, typed } = fakeGoogle(
      {
        id: { url: ID, visible: [GOOGLE.email], onEnter: () => "pwd" },
        pwd: { url: PWD, visible: [GOOGLE.password], onEnter: () => "bad" },
        bad: { url: PWD, visible: [GOOGLE.password, GOOGLE.invalid] },
      },
      "id",
    );
    const d = new SignInDriver(page, "google", { email: "bot@x.com", password: "nope" }, {
      confirm: async () => false,
      onDone: () => {},
    });
    await d.start();
    await until(() => d.state.phase === "error");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(d.state).toEqual({ phase: "error", error: "wrong_password" });
    expect(typed.filter((t) => t.selector === GOOGLE.password)).toHaveLength(1);
    d.stop();
    vi.useRealTimers();
  });

  it("waits for a code, types the one submitted, and hands an unknown page to the browser", async () => {
    vi.useFakeTimers();
    const totp = "https://accounts.google.com/v3/signin/challenge/totp";
    const { page, typed } = fakeGoogle(
      {
        code: { url: totp, visible: [GOOGLE.code], onEnter: () => "odd" },
        odd: { url: "https://accounts.google.com/v3/signin/challenge/new-thing", visible: [] },
      },
      "code",
    );
    const d = new SignInDriver(page, "google", { email: "bot@x.com", password: "pw" }, {
      confirm: async () => false,
      onDone: () => {},
    });
    await d.start();
    await until(() => d.state.phase === "code");
    expect(d.state).toMatchObject({ phase: "code", method: "authenticator" });
    expect(d.submitCode("123456")).toBe(true);
    await until(() => d.state.phase === "browser");
    expect(typed).toEqual([{ selector: GOOGLE.code, value: "123456" }]);
    d.stop();
    vi.useRealTimers();
  });

  it("without credentials, shows the browser at the first form", async () => {
    vi.useFakeTimers();
    const { page, typed } = fakeGoogle({ id: { url: ID, visible: [GOOGLE.email] } }, "id");
    const d = new SignInDriver(page, "google", {}, { confirm: async () => false, onDone: () => {} });
    await d.start();
    await until(() => d.state.phase === "browser");
    expect(typed).toEqual([]);
    d.stop();
    vi.useRealTimers();
  });

  it("answers an authenticator challenge itself from the 2FA key, no person asked", async () => {
    vi.useFakeTimers();
    const onDone = vi.fn();
    const { page, typed } = fakeGoogle(
      {
        totp: { url: TOTP, visible: [GOOGLE.code], onEnter: (v) => (/^\d{6}$/.test(v) ? "home" : "bad") },
        bad: { url: TOTP, visible: [GOOGLE.code, GOOGLE.invalid] },
        home: { url: "https://myaccount.google.com/", visible: [] },
      },
      "totp",
    );
    const d = new SignInDriver(page, "google", { email: "bot@x.com", password: "p", totpSecret: TOTP_SECRET }, {
      confirm: async () => true,
      onDone,
    });
    await d.start();
    await until(() => onDone.mock.calls.length > 0);
    expect(d.state).toEqual({ phase: "signed_in" });
    // One generated six-digit code, typed into the authenticator field, no prompt shown.
    expect(typed).toHaveLength(1);
    expect(typed[0]).toMatchObject({ selector: GOOGLE.code });
    expect(typed[0].value).toMatch(/^\d{6}$/);
    d.stop();
    vi.useRealTimers();
  });

  it("drops to a clean code prompt when a generated code is refused, not a scary error", async () => {
    vi.useFakeTimers();
    const { page, typed } = fakeGoogle(
      { totp: { url: TOTP, visible: [GOOGLE.code], onEnter: () => "bad" }, bad: { url: TOTP, visible: [GOOGLE.code, GOOGLE.invalid] } },
      "totp",
    );
    const d = new SignInDriver(page, "google", { email: "bot@x.com", password: "p", totpSecret: TOTP_SECRET }, {
      confirm: async () => false,
      onDone: () => {},
    });
    await d.start();
    await until(() => d.state.phase === "code");
    await vi.advanceTimersByTimeAsync(3_000);
    // Exactly one automatic attempt (never retried into a lockout), then a
    // plain prompt, since the person never typed anything, so no "wrong code".
    expect(typed).toHaveLength(1);
    expect(d.state).toMatchObject({ phase: "code" });
    expect((d.state as { error?: string }).error).toBeUndefined();
    d.stop();
    vi.useRealTimers();
  });

  it("reports a genuinely wrong code the PERSON typed as an error", async () => {
    vi.useFakeTimers();
    // No secret: the field is manual from the start.
    const { page } = fakeGoogle(
      { totp: { url: TOTP, visible: [GOOGLE.code], onEnter: () => "bad" }, bad: { url: TOTP, visible: [GOOGLE.code, GOOGLE.invalid] } },
      "totp",
    );
    const d = new SignInDriver(page, "google", { email: "bot@x.com", password: "p" }, {
      confirm: async () => false,
      onDone: () => {},
    });
    await d.start();
    await until(() => d.state.phase === "code");
    expect(d.submitCode("000000")).toBe(true);
    await until(() => d.state.phase === "code" && (d.state as { error?: string }).error === "wrong_code");
    d.stop();
    vi.useRealTimers();
  });

  it("answers Microsoft's ambiguous one code box from the key (a gamble with a safe fallback)", async () => {
    vi.useFakeTimers();
    const OTC = "https://login.microsoftonline.com/common/SAS/ProcessAuth";
    const onDone = vi.fn();
    let url = OTC;
    let value = "";
    const typed: string[] = [];
    const page = {
      url: () => url,
      goto: async () => {
        url = OTC;
      },
      evaluate: async () => "",
      locator: (selector: string) => ({
        first: () => ({
          isVisible: async () => selector.includes("otc") && url === OTC,
          fill: async (v: string) => {
            value = v;
            typed.push(v);
          },
          inputValue: async () => value,
          press: async () => {
            if (/^\d{6}$/.test(value)) url = "https://teams.microsoft.com/v2/";
            value = "";
          },
          click: async () => {},
        }),
      }),
    } as unknown as Page;
    const d = new SignInDriver(page, "teams", { email: "b@x.com", password: "p", totpSecret: TOTP_SECRET }, {
      confirm: async () => true,
      onDone,
    });
    await d.start();
    await until(() => onDone.mock.calls.length > 0);
    expect(typed).toHaveLength(1);
    expect(typed[0]).toMatch(/^\d{6}$/);
    d.stop();
    vi.useRealTimers();
  });

  it("picks the authenticator option on a method chooser when it holds the key", async () => {
    vi.useFakeTimers();
    const SEL = "https://accounts.google.com/v3/signin/challenge/selection";
    let clicked = false;
    const screens: Record<string, { url: string; visible: string[] }> = {
      sel: { url: SEL, visible: [] },
      totp: { url: TOTP, visible: [GOOGLE.code] },
    };
    let current = "sel";
    const page = {
      url: () => screens[current].url,
      goto: async () => {
        current = "sel";
      },
      evaluate: async () => "",
      locator: (selector: string) => ({
        first: () => ({
          isVisible: async () => screens[current].visible.includes(selector),
          fill: async () => {},
          inputValue: async () => "",
          press: async () => {},
          click: async () => {
            if (selector.includes("challenge/totp")) {
              clicked = true;
              current = "totp";
            }
          },
        }),
      }),
    } as unknown as Page;
    const d = new SignInDriver(page, "google", { email: "b@x.com", password: "p", totpSecret: TOTP_SECRET }, {
      confirm: async () => false,
      onDone: () => {},
    });
    await d.start();
    await until(() => clicked);
    expect(clicked).toBe(true);
    d.stop();
    vi.useRealTimers();
  });

  it("answers a Zoom code challenge from the key too (holding a key means the 2FA is an app)", async () => {
    vi.useFakeTimers();
    const onDone = vi.fn();
    const { page, typed } = oneCodePage("https://zoom.us/signin", ZOOM.code, "https://zoom.us/profile");
    const d = new SignInDriver(page, "zoom", { email: "b@x.com", password: "p", totpSecret: TOTP_SECRET }, {
      confirm: async () => true,
      onDone,
    });
    await d.start();
    await until(() => onDone.mock.calls.length > 0);
    expect(typed).toHaveLength(1);
    expect(typed[0]).toMatch(/^\d{6}$/);
    d.stop();
    vi.useRealTimers();
  });

  it("does NOT guess a TOTP on a texted (sms) code (our code would always be wrong there)", async () => {
    vi.useFakeTimers();
    const SMS = "https://accounts.google.com/v3/signin/challenge/ipp";
    const { page, typed } = fakeGoogle({ sms: { url: SMS, visible: [GOOGLE.code] } }, "sms");
    const d = new SignInDriver(page, "google", { email: "b@x.com", password: "p", totpSecret: TOTP_SECRET }, {
      confirm: async () => false,
      onDone: () => {},
    });
    await d.start();
    await until(() => d.state.phase === "code");
    await vi.advanceTimersByTimeAsync(3_000);
    // Straight to the person; nothing auto-typed.
    expect(typed).toEqual([]);
    expect(d.state).toMatchObject({ phase: "code", method: "sms" });
    d.stop();
    vi.useRealTimers();
  });
});

describe("mayTypeOn", () => {
  it("allows only the vendor's own HTTPS sign-in host", () => {
    expect(mayTypeOn("google", "https://accounts.google.com/v3/signin/challenge/pwd")).toBe(true);
    expect(mayTypeOn("google", "http://accounts.google.com/")).toBe(false);
    expect(mayTypeOn("google", "https://accounts.google.com.evil.example/")).toBe(false);
    expect(mayTypeOn("teams", "https://login.microsoftonline.com/common/login")).toBe(true);
    expect(mayTypeOn("teams", "https://adfs.example.com/")).toBe(false);
    expect(mayTypeOn("zoom", "https://us05web.zoom.us/signin")).toBe(true);
  });
});

/** Like fakeGoogle, plus clicks that move the flow on, and which URL each value was typed on. */
interface FlowScreen {
  url: string;
  visible: string[];
  onEnter?: (value: string) => string;
  onClick?: Record<string, string>;
}

function fakeFlow(screens: Record<string, FlowScreen>, start: string) {
  let current = start;
  const typed: Array<{ value: string; url: string }> = [];
  const clicked: string[] = [];
  const values = new Map<string, string>();
  const page = {
    url: () => screens[current].url,
    goto: async () => {
      current = start;
    },
    evaluate: async () => "",
    locator: (selector: string) => ({
      first: () => ({
        isVisible: async () => screens[current].visible.includes(selector),
        fill: async (value: string) => {
          values.set(selector, value);
          typed.push({ value, url: screens[current].url });
        },
        inputValue: async () => values.get(selector) ?? "",
        press: async () => {
          const next = screens[current].onEnter?.(values.get(selector) ?? "");
          values.clear();
          if (next) current = next;
        },
        click: async () => {
          clicked.push(selector);
          const next = screens[current].onClick?.[selector];
          if (next) current = next;
        },
      }),
    }),
  } as unknown as Page;
  return { page, typed, clicked };
}

describe("SignInDriver, a Zoom account that signs in with Microsoft", () => {
  const EMAIL = "notetaker@acme.com";
  const ZOOM_SIGNIN = "https://zoom.us/signin#/login";
  const MS = "https://login.microsoftonline.com/common/oauth2/v2.0/authorize";
  const TILE = microsoftAccountTile(EMAIL);

  it("picks the account's own row on 'Pick an account' and finishes with no password typed", async () => {
    vi.useFakeTimers();
    const { page, typed, clicked } = fakeFlow(
      {
        signin: { url: ZOOM_SIGNIN, visible: [ZOOM.email], onEnter: () => "picker" },
        picker: { url: MS, visible: [MICROSOFT.picker, TILE], onClick: { [TILE]: "home" } },
        home: { url: "https://zoom.us/profile", visible: [] },
      },
      "signin",
    );
    const onDone = vi.fn();
    const d = new SignInDriver(page, "zoom", { email: EMAIL, password: "zoom-pw" }, { confirm: async () => true, onDone });
    await d.start();
    await until(() => onDone.mock.calls.length > 0);
    expect(d.state).toEqual({ phase: "signed_in" });
    expect(typed.map((t) => t.value)).toEqual([EMAIL]);
    expect(clicked).toEqual([TILE]);
    d.stop();
    vi.useRealTimers();
  });

  it("never sends the Zoom password to Microsoft: with no Microsoft password stored, a person finishes it", async () => {
    vi.useFakeTimers();
    const { page, typed } = fakeFlow(
      {
        signin: { url: ZOOM_SIGNIN, visible: [ZOOM.email], onEnter: () => "pwd" },
        pwd: { url: MS, visible: [MICROSOFT.password] },
      },
      "signin",
    );
    const d = new SignInDriver(page, "zoom", { email: EMAIL, password: "zoom-pw" }, { confirm: async () => false, onDone: vi.fn() });
    await d.start();
    await until(() => d.state.phase === "browser");
    expect(d.state).toMatchObject({ phase: "browser" });
    expect(typed.map((t) => t.value)).toEqual([EMAIL]);
    d.stop();
    vi.useRealTimers();
  });

  it("types the Microsoft account's own password on Microsoft's page, and says yes to staying signed in", async () => {
    vi.useFakeTimers();
    const { page, typed, clicked } = fakeFlow(
      {
        signin: { url: ZOOM_SIGNIN, visible: [ZOOM.email], onEnter: () => "pwd" },
        pwd: { url: MS, visible: [MICROSOFT.password], onEnter: (v) => (v === "ms-pw" ? "kmsi" : "pwd") },
        kmsi: { url: "https://login.microsoftonline.com/kmsi", visible: [MICROSOFT.kmsi], onClick: { [MICROSOFT.yes]: "home" } },
        home: { url: "https://zoom.us/profile", visible: [] },
      },
      "signin",
    );
    const onDone = vi.fn();
    const d = new SignInDriver(
      page,
      "zoom",
      { email: EMAIL, password: "zoom-pw", microsoft: { password: "ms-pw" } },
      { confirm: async () => true, onDone },
    );
    await d.start();
    await until(() => onDone.mock.calls.length > 0);
    expect(d.state).toEqual({ phase: "signed_in" });
    expect(typed).toEqual([
      { value: EMAIL, url: ZOOM_SIGNIN },
      { value: "ms-pw", url: MS },
    ]);
    expect(clicked).toEqual([MICROSOFT.yes]);
    d.stop();
    vi.useRealTimers();
  });

  it("hands 'Pick an account' to a person when this account's row is not on it", async () => {
    vi.useFakeTimers();
    const { page, clicked } = fakeFlow(
      {
        signin: { url: ZOOM_SIGNIN, visible: [ZOOM.email], onEnter: () => "picker" },
        picker: { url: MS, visible: [MICROSOFT.picker, microsoftAccountTile("someone-else@acme.com")] },
      },
      "signin",
    );
    const d = new SignInDriver(page, "zoom", { email: EMAIL }, { confirm: async () => false, onDone: vi.fn() });
    await d.start();
    await until(() => d.state.phase === "browser");
    expect(d.state).toMatchObject({ phase: "browser" });
    expect(clicked).toEqual([]);
    d.stop();
    vi.useRealTimers();
  });

  it("clicks a row that went nowhere once more after a pause, then leaves the page to a person for good", async () => {
    vi.useFakeTimers();
    const { page, clicked } = fakeFlow(
      {
        signin: { url: ZOOM_SIGNIN, visible: [ZOOM.email], onEnter: () => "picker" },
        picker: { url: MS, visible: [MICROSOFT.picker, TILE] },
      },
      "signin",
    );
    const d = new SignInDriver(page, "zoom", { email: EMAIL }, { confirm: async () => false, onDone: vi.fn() });
    await d.start();
    await until(() => d.state.phase === "browser");
    expect(d.state).toMatchObject({ phase: "browser" });
    expect(clicked).toEqual([TILE, TILE]);
    // Once the page is a person's, the row is theirs: no more clicks, and the
    // phase never flips back (the Connect page would unmount the live browser).
    const phases = new Set<string>();
    for (let i = 0; i < 60; i++) {
      await vi.advanceTimersByTimeAsync(500);
      phases.add(d.state.phase);
    }
    expect([...phases]).toEqual(["browser"]);
    expect(clicked).toEqual([TILE, TILE]);
    d.stop();
    vi.useRealTimers();
  });

  it("hands Microsoft's refusal of the saved Microsoft password to a person, naming it, and remembers it", async () => {
    vi.useFakeTimers();
    resetMicrosoftPasswordRefusal();
    const { page, typed } = fakeFlow(
      {
        signin: { url: ZOOM_SIGNIN, visible: [ZOOM.email], onEnter: () => "pwd" },
        pwd: { url: MS, visible: [MICROSOFT.password], onEnter: () => "refused" },
        refused: { url: MS, visible: [MICROSOFT.password, MICROSOFT.passwordError] },
      },
      "signin",
    );
    const d = new SignInDriver(
      page,
      "zoom",
      { email: EMAIL, password: "zoom-pw", microsoft: { password: "stale-ms-pw" } },
      { confirm: async () => false, onDone: vi.fn() },
    );
    await d.start();
    await until(() => d.state.phase === "browser");
    // Not the Zoom form's "that password didn't work": the admin's Zoom
    // password never reached Microsoft.
    expect(d.state).toMatchObject({ phase: "browser", reason: expect.stringContaining("saved Microsoft password") });
    for (let i = 0; i < 10; i++) await vi.advanceTimersByTimeAsync(1000);
    expect(d.state).toMatchObject({ phase: "browser" });
    expect(typed.map((t) => t.value)).toEqual([EMAIL, "stale-ms-pw"]);
    expect(microsoftPasswordRefused(EMAIL, "stale-ms-pw")).toBe(true);
    expect(microsoftPasswordRefused(EMAIL, "new-ms-pw")).toBe(false);
    resetMicrosoftPasswordRefusal();
    d.stop();
    vi.useRealTimers();
  });
});

describe("SignInDriver, Teams", () => {
  it("remembers a password Microsoft refused, so no later attempt types it again", async () => {
    vi.useFakeTimers();
    resetMicrosoftPasswordRefusal();
    const MS = "https://login.microsoftonline.com/common/oauth2/v2.0/authorize";
    const { page } = fakeFlow(
      {
        email: { url: MS, visible: [MICROSOFT.email], onEnter: () => "pwd" },
        pwd: { url: MS, visible: [MICROSOFT.password], onEnter: () => "refused" },
        refused: { url: MS, visible: [MICROSOFT.password, MICROSOFT.passwordError] },
      },
      "email",
    );
    const d = new SignInDriver(
      page,
      "teams",
      { email: "notetaker@acme.com", password: "stale-pw" },
      { confirm: async () => false, onDone: vi.fn() },
    );
    await d.start();
    await until(() => d.state.phase === "error");
    expect(d.state).toEqual({ phase: "error", error: "wrong_password" });
    expect(microsoftPasswordRefused("Notetaker@Acme.com", "stale-pw")).toBe(true);
    resetMicrosoftPasswordRefusal();
    d.stop();
    vi.useRealTimers();
  });
});

describe("waitsOnPerson", () => {
  it("is every phase only a person can move on, and none the bot is working through", () => {
    const waits: DriverState[] = [
      { phase: "browser", reason: "x" },
      { phase: "error", error: "wrong_password" },
      { phase: "approve", number: "42" },
      { phase: "code", method: "sms" },
    ];
    const moving: DriverState[] = [
      { phase: "working", step: "opening" },
      { phase: "working", step: "code" },
      { phase: "signed_in" },
    ];
    for (const s of waits) expect(waitsOnPerson(s)).toBe(true);
    for (const s of moving) expect(waitsOnPerson(s)).toBe(false);
  });
});

describe("mayTypeOn, Zoom", () => {
  it("still types Zoom's own credentials only on zoom.us", () => {
    expect(mayTypeOn("zoom", "https://zoom.us/signin")).toBe(true);
    expect(mayTypeOn("zoom", "https://login.microsoftonline.com/common/oauth2/v2.0/authorize")).toBe(false);
  });
});
