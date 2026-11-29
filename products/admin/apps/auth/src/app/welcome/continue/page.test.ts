import { createElement, type ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `/welcome/continue` and `/welcome/closed`, the two pages of the setup link.
 * Neither is ever given the token (it has no query to read and no prop for
 * one), so what is pinned here is what they do with the proof cookie: only a
 * good one inside an open window draws the button, and every refusal is one
 * page. That the token-bearing request returns no document is route.test.ts.
 */

const state = vi.hoisted(() => ({
  cookie: undefined as string | undefined,
  ownerExists: false,
  mail: false,
  signedInByMail: false,
  existingName: null as string | null,
}));

vi.mock("@/config/env", () => ({
  env: () => ({
    APP_SECRET: "unit-test-secret-0123456789abcdef",
    APP_ORIGIN: "https://admin.example.com",
    ADMIN_SETUP_TOKEN: "setup-token-0123456789abcdefghijklmnopqrstuv",
    BOOTSTRAP_ADMIN_EMAIL: "owner@northstar.example",
  }),
  googleOidcConfig: () => null,
  entraConfig: () => null,
  emailSignInConfig: () => (state.mail ? {} : null),
}));
vi.mock("@/db/client", () => ({ db: {} }));
// The Owner's account as it stands: none before the first visit, a named one on a second.
vi.mock("@/modules/identities/service", () => ({
  IDENTITY_NAME_MAX: 120,
  findByEmail: async () => (state.existingName === null ? null : { name: state.existingName }),
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      name === "__Host-codefox_admin_setup" && state.cookie !== undefined ? { name, value: state.cookie } : undefined,
  }),
}));
vi.mock("@/modules/grants/service", () => ({ activeOwnerExists: async () => state.ownerExists }));
// Whether anybody's last sign-in was by the mail sender: what `identities.last_login_method` answers.
vi.mock("@/modules/signin/sign-in-record", () => ({
  someoneLastSignedInBy: async () => state.signedInByMail,
  noteSignedIn: async () => undefined,
}));
const signInWithEmail = vi.fn();
vi.mock("@/modules/signin/email", () => ({ signInWithEmail: (...args: unknown[]) => signInWithEmail(...args) }));
vi.mock("@/modules/audit/service", () => ({ writeAudit: async () => undefined }));
// The card's chrome (theme switch, dock) needs a mounted router; the page's own content is what is read here.
vi.mock("@/components/auth-shell", () => ({
  AuthShell: ({ children }: { children: ReactNode }) => createElement("main", null, children),
}));

const { default: SetupContinuePage } = await import("./page");
const { default: SetupLinkClosedPage } = await import("../closed/page");
const { mintSetupProof } = await import("@/modules/signin/setup-link");

const draw = async () => renderToString(await SetupContinuePage());
const closed = async (query: Record<string, string> = {}) =>
  renderToString(await SetupLinkClosedPage({ searchParams: Promise.resolve(query) }));

beforeEach(() => {
  Object.assign(state, { cookie: mintSetupProof()!, ownerExists: false, mail: false, signedInByMail: false, existingName: null });
  signInWithEmail.mockClear();
});

describe("/welcome/continue", () => {
  it("with a good proof inside the window, asks to continue as the bootstrap address", async () => {
    const html = await draw();
    expect(html).toContain("Continue as <!-- -->owner@northstar.example");
    expect(html).toMatch(/<form[^>]*action="\/api\/auth\/setup"[^>]*method="post"/);
  });

  it("asks the Owner's name, since this is where their account is made", async () => {
    expect(await draw()).toMatch(/<input(?=[^>]*\bname="name")(?=[^>]*\brequired)[^>]*>/);
  });

  it("opened a second time, fills in the Owner's name and no longer requires it", async () => {
    state.existingName = "Nadia Owner";
    const html = await draw();
    expect(html).toMatch(/<input(?=[^>]*\bname="name")(?=[^>]*\bvalue="Nadia Owner")[^>]*>/);
    expect(html).not.toMatch(/<input(?=[^>]*\bname="name")(?=[^>]*\brequired)[^>]*>/);
  });

  it("the one button is the page's primary action, not an outline one", async () => {
    expect(await draw()).toMatch(/<button[^>]*class="[^"]*fx-btn-primary[^"]*"[^>]*>Continue as/);
  });

  it("lockout: an Owner and a mail sender nobody has signed in by still get the button", async () => {
    Object.assign(state, { ownerExists: true, mail: true });
    expect(await draw()).toContain("Continue as <!-- -->owner@northstar.example");
  });

  it("attack: the page holds nothing to steal: no hidden field, and the proof stays in its cookie", async () => {
    const html = await draw();
    expect(html).not.toMatch(/type="hidden"/);
    expect(html).not.toContain(state.cookie!);
    expect(html).not.toContain(state.cookie!.split(".")[1]!);
  });

  it("attack: prefetch. Drawing the page signs nobody in", async () => {
    await draw();
    expect(signInWithEmail).not.toHaveBeenCalled();
  });

  it("attack: no proof, a forged one or the wrong shape gets the plain refusal, never the button", async () => {
    const refusal = await closed();
    for (const cookie of [undefined, "", "0".repeat(64), `9999999999999.${"0".repeat(64)}`, "setup-token-0123456789abcdefghijklmnopqrstuv"]) {
      state.cookie = cookie;
      expect(await draw()).toBe(refusal);
    }
    expect(refusal).toContain("This setup link is closed. It stops working once somebody has signed in another way. Sign in instead.");
    expect(refusal).toContain('href="/signin"');
    expect(refusal).not.toContain("owner@northstar.example");
  });

  it("attack: a good proof after the window has shut gets the same refusal", async () => {
    Object.assign(state, { ownerExists: true, mail: true, signedInByMail: true });
    expect(await draw()).toBe(await closed());
  });

  it("a proof that lapsed says the page sat open too long", async () => {
    state.cookie = mintSetupProof(Date.now() - 11 * 60_000)!;
    const html = await draw();
    expect(html).toBe(await closed({ expired: "1" }));
    expect(html).toContain("Open your setup link again.");
    expect(html).not.toContain("Continue as");
  });
});
