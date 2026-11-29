import { createElement, isValidElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../../messages/en.json";
import { resetCodefoxAdminProbes } from "@codefox/shared/auth/codefox-client.ts";
import { packEntraState } from "@codefox/shared/auth/entra.ts";
import { ENTRA_OAUTH_COOKIE } from "@/modules/auth/entra-cookie";
import type { SignInDoor } from "./sign-in-doors";
import { GET as googleStart } from "@/app/api/auth/google/start/route";
import { GET as entraStart } from "@/app/api/auth/entra/start/route";
import { GET as entraCallback } from "@/app/api/auth/entra/callback/route";
import LoginPage from "@/app/(auth)/login/page";
import { CodefoxSignInButton, GoogleSignInButton, MicrosoftSignInButton } from "@/app/(auth)/login/google-button";
import { PasswordForm } from "@/app/(auth)/login/password-form";
import { SetPasswordRow } from "@/app/(crm)/settings/password-form";

/**
 * The suite's door rule as Fennec serves it (`signInDoors`). With Codefox Admin
 * configured, "Continue with Codefox" is the one federated door: Fennec's own
 * Google and Microsoft doors are dark — no button, a refusing start route, a
 * refusing Entra callback — so nobody gets in past the grant Admin checks.
 * Standalone, each configured provider is a door. The words around the doors
 * name the one drawn. Only the environment is faked here, never the rule.
 */

const ORIGIN = "https://crm.test";
const box = vi.hoisted(() => ({ codefox: true, google: true, entra: true }));

class RedirectError extends Error {
  constructor(public readonly to: string) {
    super(`redirect:${to}`);
  }
}

vi.mock("@/config/env", () => ({
  env: () => ({ APP_ORIGIN: "https://crm.test", NODE_ENV: "production" }),
  features: { codefoxSso: () => box.codefox, googleSso: () => box.google, entraSso: () => box.entra },
  entraConfig: () =>
    box.entra
      ? {
          clientId: "entra-client",
          clientSecret: "entra-secret",
          redirectUri: "https://crm.test/api/auth/entra/callback",
          allowedTenants: ["11111111-2222-3333-4444-555555555555"],
        }
      : null,
  allowedEmailDomains: () => ["crm.test"],
  codefoxAuthConfig: () =>
    box.codefox ? { issuer: "https://admin.test", clientId: "fennec", redirectUri: "https://crm.test/api/auth/codefox/callback" } : null,
}));
vi.mock("@/modules/integrations/google/oauth", () => ({
  authorizeUrl: () => "https://accounts.google.com/o/oauth2/v2/auth?client_id=google-client",
}));
// Microsoft is never called: the stub fails, so a callback that gets past the
// door lands on ?error=failed and signs nobody in.
const exchangeEntraCode = vi.hoisted(() => vi.fn(async () => ({ ok: false, failure: "code_rejected", detail: "stub" })));
vi.mock("@codefox/shared/auth/entra.ts", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  exchangeEntraCode,
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new RedirectError(to);
  },
}));
vi.mock("@/db/client", () => ({ db: {} }));
vi.mock("@/lib/session", () => ({
  getCurrentUser: async () => null,
  clearSessionCookie: async () => {},
  setSessionCookie: async () => {},
}));
vi.mock("@/modules/auth/service", () => ({ createSession: async () => "tok", findOrCreateSsoUser: async () => null }));
vi.mock("@/modules/access/feed", () => ({ decideAccess: async () => ({ allow: true }) }));
// The real catalogue, so the sentences below are the ones a person reads.
vi.mock("next-intl/server", async () => {
  const { createTranslator } = await import("next-intl");
  const messages: Record<string, unknown> = (await import("../../../messages/en.json")).default;
  return { getTranslations: async (namespace: string) => createTranslator({ locale: "en", messages, namespace }) };
});
vi.mock("@brand/react/Fox", () => ({ Fox: () => null }));
// A static render never submits, so the two forms' actions never run. What a
// submit answered is `form.state`, handed back by `useActionState` per case.
vi.mock("@/app/(auth)/actions", () => ({ loginAction: async () => ({}) }));
// The company running the instance, which the "Continue with …" door names.
const brand = vi.hoisted(() => ({ name: "Codefox" }));
vi.mock("@/lib/portal-brand", () => ({ signInName: async () => brand.name }));
vi.mock("@/app/(crm)/settings/actions", () => ({ setPasswordAction: async () => ({}) }));
const form = vi.hoisted(() => ({ state: {} as Record<string, unknown> }));
vi.mock("react", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useActionState: () => [form.state, () => {}, false],
}));

beforeEach(() => {
  Object.assign(box, { codefox: true, google: true, entra: true });
  form.state = {};
  exchangeEntraCode.mockClear();
});

type Route = (req: NextRequest) => Promise<Response>;
const go = async (route: Route, path: string, init?: { headers: Record<string, string> }) =>
  (await route(new NextRequest(`${ORIGIN}${path}`, init))).headers.get("location");

describe("the Google and Microsoft start routes", () => {
  it("refuse under Codefox, with their own clients configured", async () => {
    expect(await go(googleStart, "/api/auth/google/start")).toBe(`${ORIGIN}/login?error=sso_unavailable`);
    expect(await go(entraStart, "/api/auth/entra/start")).toBe(`${ORIGIN}/login?error=sso_unavailable`);
  });

  it("send to the provider on a standalone instance", async () => {
    box.codefox = false;
    expect(await go(googleStart, "/api/auth/google/start")).toMatch(/^https:\/\/accounts\.google\.com\//);
    expect(await go(entraStart, "/api/auth/entra/start")).toMatch(/^https:\/\/login\.microsoftonline\.com\//);
  });

  it("refuse when their provider is not configured", async () => {
    Object.assign(box, { codefox: false, google: false, entra: false });
    expect(await go(googleStart, "/api/auth/google/start")).toBe(`${ORIGIN}/login?error=sso_unavailable`);
    expect(await go(entraStart, "/api/auth/entra/start")).toBe(`${ORIGIN}/login?error=sso_unavailable`);
  });
});

/**
 * The Entra state cookie is plain JSON, so anyone can write one matching the
 * state they put in the URL and finish a Microsoft sign-in by hand. Only the
 * door decides whether that code is redeemed.
 */
describe("the Microsoft callback", () => {
  const land = () =>
    go(entraCallback, "/api/auth/entra/callback?code=c&state=s", {
      headers: {
        cookie: `${ENTRA_OAUTH_COOKIE}=${encodeURIComponent(packEntraState({ state: "s", verifier: "v", nonce: "n" }))}`,
      },
    });

  it("refuses under Codefox before redeeming anything", async () => {
    expect(await land()).toBe(`${ORIGIN}/login?error=sso_unavailable`);
    expect(exchangeEntraCode).not.toHaveBeenCalled();
  });

  it("redeems the code on a standalone instance", async () => {
    box.codefox = false;
    expect(await land()).toBe(`${ORIGIN}/login?error=failed`);
    expect(exchangeEntraCode).toHaveBeenCalledTimes(1);
  });
});

/** The login page's buttons, words and door, read off the tree it returns:
 *  the buttons are async server components a static render cannot run. */
/** The page as a person reads it. `signed_out` by default: the page drawn rather than the start of a sign-in. */
async function loginPage(params: Record<string, string> = { signed_out: "1" }) {
  const drawn = new Set<unknown>();
  const words: string[] = [];
  let door: unknown;
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (typeof node === "string") return void words.push(node);
    if (!isValidElement(node)) return;
    drawn.add(node.type);
    const props = node.props as { children?: unknown; door?: unknown; title?: unknown; intro?: unknown; error?: unknown };
    if (node.type === PasswordForm) door = props.door;
    // The suite's sign-in card takes its title, its line and its refusal as props (SignInScreen).
    for (const text of [props.title, props.intro, props.error]) if (typeof text === "string") words.push(text);
    walk(props.children);
  };
  walk(await LoginPage({ searchParams: Promise.resolve(params) }));
  return {
    buttons: {
      codefox: drawn.has(CodefoxSignInButton),
      google: drawn.has(GoogleSignInButton),
      entra: drawn.has(MicrosoftSignInButton),
    },
    words,
    door,
  };
}

describe("the login page", () => {
  // Signed in once, signed in everywhere: a bare /login goes straight to Admin, but only while Admin answers.
  describe("the auto-start through Admin", () => {
    const health = (status: number | "refused") =>
      vi.fn(async (_input?: unknown) => {
        if (status === "refused") throw new TypeError("fetch failed");
        return new Response(null, { status });
      });
    beforeEach(() => resetCodefoxAdminProbes());
    afterEach(() => {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
      resetCodefoxAdminProbes();
    });

    it("sends a bare /login to Admin, keeping where the person was headed, while Admin answers", async () => {
      const fetchMock = health(200);
      vi.stubGlobal("fetch", fetchMock);
      await expect(LoginPage({ searchParams: Promise.resolve({ next: "/deals" }) })).rejects.toMatchObject({
        to: "/api/auth/codefox/start?next=%2Fdeals",
      });
      expect(String(fetchMock.mock.calls[0]?.[0])).toBe("https://admin.test/api/health");
    });

    it.each([502, "refused"] as const)("draws the page as before while Admin is down (%s)", async (status) => {
      vi.stubGlobal("fetch", health(status));
      vi.spyOn(console, "warn").mockImplementation(() => {});
      expect((await loginPage({})).buttons.codefox).toBe(true);
    });

    it("never asks Admin after a sign-out, a refusal or for the password door", async () => {
      const fetchMock = health(200);
      vi.stubGlobal("fetch", fetchMock);
      for (const params of [{ signed_out: "1" }, { error: "failed" }, { local: "1" }] as Record<string, string>[]) await loginPage(params);
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  it.each([
    {
      instance: "Codefox, with Google and Microsoft clients set (production's shape)",
      env: { codefox: true, google: true, entra: true },
      buttons: { codefox: true, google: false, entra: false },
      door: "codefox",
      subtitle: "Continue with Codefox, or your password.",
    },
    {
      instance: "Google and Microsoft",
      env: { codefox: false, google: true, entra: true },
      buttons: { codefox: false, google: true, entra: true },
      door: "both",
      subtitle: "Continue with your Google or Microsoft account, or your password.",
    },
    {
      // Today's words: a standalone Google install reads exactly as before.
      instance: "Google alone",
      env: { codefox: false, google: true, entra: false },
      buttons: { codefox: false, google: true, entra: false },
      door: "google",
      subtitle: "Continue with your Google account, or your password.",
    },
    {
      instance: "Microsoft alone",
      env: { codefox: false, google: false, entra: true },
      buttons: { codefox: false, google: false, entra: true },
      door: "entra",
      subtitle: "Continue with your Microsoft account, or your password.",
    },
    {
      instance: "passwords only",
      env: { codefox: false, google: false, entra: false },
      buttons: { codefox: false, google: false, entra: false },
      door: "none",
      subtitle: "Sign in with your email and password.",
    },
  ])("draws only the open doors, and names them, on $instance", async ({ env, buttons, door, subtitle }) => {
    Object.assign(box, env);
    const page = await loginPage();
    expect(page.buttons).toEqual(buttons);
    expect(page.door).toBe(door);
    expect(page.words).toContain(subtitle);
  });

  it("on a customer's own install the door names that company, never Codefox", async () => {
    Object.assign(box, { codefox: true, google: true, entra: true });
    brand.name = "Brightflow Plumbing";
    try {
      const page = await loginPage();
      expect(page.words).toContain("Continue with Brightflow Plumbing, or your password.");
      expect(JSON.stringify(await CodefoxSignInButton({ name: brand.name }))).toContain("Continue with Brightflow Plumbing");
    } finally {
      brand.name = "Codefox";
    }
  });

  // Off the listed domains Google still lets in the members and the people
  // invited (`findOrCreateSsoUser`'s known-only path), and the caption under
  // the button told them it was not for them.
  it("says Google sign-in is also for the members and the people invited", async () => {
    Object.assign(box, { codefox: false, google: true, entra: false });
    expect((await loginPage()).words).toContain(
      "Google sign-in is for accounts on this workspace's domains, its members and the people it has invited.",
    );
  });

  // Microsoft admits on the same terms, so with both buttons drawn the caption
  // speaks for both, not for Google alone.
  it("speaks for Google and Microsoft when both buttons are drawn", async () => {
    Object.assign(box, { codefox: false, google: true, entra: true });
    expect((await loginPage()).words).toContain(
      "Google and Microsoft sign-in are for accounts on this workspace's domains or in its Microsoft directories, its members and the people it has invited.",
    );
  });
});

/** Client markup as the app renders it: inside the provider the root layout mounts. */
const render = (element: ReactElement) =>
  renderToStaticMarkup(createElement(NextIntlClientProvider, { locale: "en", timeZone: "UTC", messages: en, children: element }));

describe("the password form", () => {
  // Every staff account starts with no password, so this is what anybody who
  // tries the form first reads. It pointed at a Google button on every instance.
  it.each<[SignInDoor, string]>([
    ["codefox", "No password is set for this account. Use “Continue with Codefox” above."],
    ["google", "This account signs in with Google, so no password is set. Use “Continue with Google” above."],
    ["entra", "This account signs in with Microsoft, so no password is set. Use “Continue with Microsoft” above."],
    ["both", "No password is set for this account. Use “Continue with Google” or “Continue with Microsoft” above."],
    ["none", "No password is set for this account, and this workspace has no other way to sign in. Ask someone who can manage Fennec."],
  ])("sends a passwordless account to the %s door", (door, hint) => {
    form.state = { error: "no_password" };
    expect(render(createElement(PasswordForm, { door, name: "Codefox" }))).toContain(hint);
  });

  // The most common sign-in error. With no door drawn there is no work
  // account to use, so it points at someone who can manage Fennec instead.
  it.each<[SignInDoor, string]>([
    ["codefox", "That email and password don&#x27;t match an account. Check your details, or use your work account."],
    ["google", "That email and password don&#x27;t match an account. Check your details, or use your work account."],
    ["none", "That email and password don&#x27;t match an account. Check your details, or ask someone who can manage Fennec."],
  ])("refuses a wrong password at the %s door without naming a missing button", (door, line) => {
    form.state = { error: "invalid" };
    expect(render(createElement(PasswordForm, { door, name: "Codefox" }))).toContain(line);
  });

  it("offers itself as the alternative only with a door above it", () => {
    expect(render(createElement(PasswordForm, { door: "codefox", name: "Codefox" }))).toContain(">or<");
    expect(render(createElement(PasswordForm, { door: "none", name: "Codefox" }))).not.toContain(">or<");
  });
});

describe("Settings' password row", () => {
  it("names the door the login page draws", () => {
    const row = (door: SignInDoor, hasPassword: boolean) => render(createElement(SetPasswordRow, { door, hasPassword }));
    // Connected to Codefox, sign-in is Admin's: the Account page draws the row only for somebody who already has a
    // password, and it says the password is the way in while Admin cannot be reached, not a second door.
    expect(row("codefox", true)).toContain(
      "You sign in through Foxden Admin. Your password opens Fennec only while Foxden Admin cannot be reached.",
    );
    expect(row("codefox", false)).not.toContain("Google");
    // A standalone Google install reads exactly as before.
    expect(row("google", false)).toContain(
      "Set a password so you can sign in without Google. Google keeps working either way.",
    );
    expect(row("google", true)).toContain("You can sign in with either Google or your password.");
  });
});
