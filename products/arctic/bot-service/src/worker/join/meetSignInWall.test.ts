import { describe, expect, it } from "vitest";
import type { Page } from "playwright";
import { classifySignInStep, clearSignInWall, meetUrlForAccount, signInWallReason } from "./meetSignInWall.js";

describe("signInWallReason", () => {
  it("flags the Google verify-it's-you interstitial by URL", () => {
    const reason = signInWallReason(
      "https://accounts.google.com/v3/signin/confirmidentifier?authuser=0&continue=https%3A%2F%2Fmeet.google.com%2Fznc-dczn-zbo"
    );
    expect(reason).toMatch(/sign.?in/i);
    expect(reason).toMatch(/Connect bot account/);
  });

  it("flags any accounts.google.com page, not just the confirm step", () => {
    expect(
      signInWallReason("https://accounts.google.com/v3/signin/challenge/pwd?TL=abc")
    ).not.toBeNull();
    expect(signInWallReason("https://accounts.google.com/ServiceLogin?hl=en")).not.toBeNull();
  });

  it("passes ordinary Meet URLs through", () => {
    expect(signInWallReason("https://meet.google.com/znc-dczn-zbo")).toBeNull();
    expect(
      signInWallReason("https://meet.google.com/znc-dczn-zbo?authuser=0&hs=122")
    ).toBeNull();
  });

  it("ignores unparseable and non-Google hosts", () => {
    expect(signInWallReason("not a url")).toBeNull();
    expect(signInWallReason("https://evilaccounts.google.com.attacker.io/signin")).toBeNull();
    expect(signInWallReason("https://myaccounts.google.example/signin")).toBeNull();
  });
});

describe("classifySignInStep", () => {
  it("labels the confirm-identifier step (the Next-button page)", () => {
    expect(
      classifySignInStep(
        "https://accounts.google.com/v3/signin/confirmidentifier?authuser=0&continue=x"
      )
    ).toBe("confirm");
  });

  it("labels the password challenge", () => {
    expect(
      classifySignInStep("https://accounts.google.com/v3/signin/challenge/pwd?TL=abc")
    ).toBe("password");
  });

  it("labels the authenticator step totp, and other challenges unsupported", () => {
    expect(
      classifySignInStep("https://accounts.google.com/v3/signin/challenge/totp?x=1")
    ).toBe("totp");
    expect(
      classifySignInStep("https://accounts.google.com/v3/signin/challenge/ipp?x=1")
    ).toBe("unsupported");
    expect(classifySignInStep("https://accounts.google.com/signin/rejected?x=1")).toBe(
      "unsupported"
    );
  });

  it("returns null off accounts.google.com — the password must never type elsewhere", () => {
    expect(classifySignInStep("https://meet.google.com/abc-defg-hij")).toBeNull();
    expect(
      classifySignInStep("https://accounts.google.com.evil.io/v3/signin/challenge/pwd")
    ).toBeNull();
    expect(classifySignInStep("garbage")).toBeNull();
  });
});

const TOTP = "https://accounts.google.com/v3/signin/challenge/totp?x=1";

/**
 * A minimal Page on the totp challenge, with a visible code field. Submitting
 * navigates to `nextUrlAfterSubmit` and, when it keeps us on the challenge
 * (a rejection), empties the field on the re-render.
 */
function pageOnTotp(nextUrlAfterSubmit: string) {
  let url = TOTP;
  let value = "";
  const page = {
    url: () => url,
    locator: () => ({
      first: () => ({
        isVisible: async () => true,
        fill: async (v: string) => {
          value = v;
        },
        inputValue: async () => value,
        press: async () => {
          url = nextUrlAfterSubmit;
          if (url === TOTP) value = ""; // refused: the form comes back empty
        },
      }),
    }),
  } as unknown as Page;
  return { page, typed: () => value };
}

describe("clearSignInWall, authenticator step", () => {
  it("clears a totp challenge with the 2FA key, no person involved", async () => {
    const { page } = pageOnTotp("https://meet.google.com/abc-defg-hij");
    const ok = await clearSignInWall(page, "pw", undefined, "JBSWY3DPEHPK3PXP");
    expect(ok).toBe(true);
  });

  it("clears a totp challenge with only a 2FA key and no password set", async () => {
    const { page } = pageOnTotp("https://meet.google.com/abc-defg-hij");
    expect(await clearSignInWall(page, "", undefined, "JBSWY3DPEHPK3PXP")).toBe(true);
  });

  it("without a 2FA key, a totp challenge is handed back to a person", async () => {
    const { page } = pageOnTotp("https://meet.google.com/abc-defg-hij");
    expect(await clearSignInWall(page, "pw", undefined)).toBe(false);
  });

  it("an unusable 2FA key fails fast rather than spinning to the deadline", async () => {
    const { page } = pageOnTotp("https://meet.google.com/abc-defg-hij");
    const started = Date.now();
    expect(await clearSignInWall(page, "pw", undefined, "not-a-key")).toBe(false);
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it("bails on a refused code (re-shown empty field) instead of retrying into a lockout", async () => {
    const { page } = pageOnTotp(TOTP); // stays on the challenge, field empties = rejection
    expect(await clearSignInWall(page, "pw", undefined, "JBSWY3DPEHPK3PXP")).toBe(false);
  });

  it("bails within the settle window when a refused code is left in the field, not at the 60s deadline", async () => {
    // Stays on the challenge AND keeps the value (no empty-field tell): the
    // bounded settle timer is what must end it.
    let url = TOTP;
    let value = "";
    const page = {
      url: () => url,
      locator: () => ({
        first: () => ({
          isVisible: async () => true,
          fill: async (v: string) => {
            value = v;
          },
          inputValue: async () => value,
          press: async () => {
            /* stays on TOTP, value retained */
          },
        }),
      }),
    } as unknown as Page;
    const started = Date.now();
    expect(await clearSignInWall(page, "pw", undefined, "JBSWY3DPEHPK3PXP")).toBe(false);
    expect(Date.now() - started).toBeLessThan(10_000); // well under CLEAR_DEADLINE_MS (60s)
  });

  it("a password step with no password set is handed back, not filled with an empty form", async () => {
    const PWD = "https://accounts.google.com/v3/signin/challenge/pwd?x=1";
    const page = {
      url: () => PWD,
      locator: () => ({ first: () => ({ isVisible: async () => true, fill: async () => {}, inputValue: async () => "", press: async () => {} }) }),
    } as unknown as Page;
    const started = Date.now();
    expect(await clearSignInWall(page, "", undefined, "JBSWY3DPEHPK3PXP")).toBe(false);
    expect(Date.now() - started).toBeLessThan(5_000);
  });
});

describe("meetUrlForAccount", () => {
  const bot = "notetaker@example.com";

  it("pins a bare Meet link to the connected account", () => {
    const out = new URL(meetUrlForAccount("https://meet.google.com/nxm-snkw-wxz", bot));
    expect(out.pathname).toBe("/nxm-snkw-wxz");
    expect(out.searchParams.get("authuser")).toBe(bot);
  });

  it("keeps the link's other parameters", () => {
    const out = new URL(meetUrlForAccount("https://meet.google.com/nxm-snkw-wxz?hs=122", bot));
    expect(out.searchParams.get("hs")).toBe("122");
    expect(out.searchParams.get("authuser")).toBe(bot);
  });

  it("never overrides an authuser the link already carries", () => {
    const url = "https://meet.google.com/nxm-snkw-wxz?authuser=2";
    expect(meetUrlForAccount(url, bot)).toBe(url);
  });

  it("leaves the link alone with no connected address", () => {
    const url = "https://meet.google.com/nxm-snkw-wxz";
    expect(meetUrlForAccount(url, null)).toBe(url);
    expect(meetUrlForAccount(url, undefined)).toBe(url);
    expect(meetUrlForAccount(url, "")).toBe(url);
  });

  it("only touches Meet over https", () => {
    for (const url of [
      "https://zoom.us/j/123",
      "http://meet.google.com/nxm-snkw-wxz",
      "https://meet.google.com.evil.io/nxm-snkw-wxz",
      "not a url",
    ]) {
      expect(meetUrlForAccount(url, bot)).toBe(url);
    }
  });
});
