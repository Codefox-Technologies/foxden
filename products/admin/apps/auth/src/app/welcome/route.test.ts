import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `GET /welcome?token=…`, as the bytes a browser, a mail scanner or a chat
 * preview receives: the whole response, headers and body. What it pins: the
 * answer is a redirect with no document, the token is in none of it, opening
 * the link signs nobody in, and every refusal is the same response.
 *
 * The response is asserted, not a component: a page at this address passed a
 * "does not render the token" test while Next wrote the address, token
 * included, into the HTML it served.
 */

const ORIGIN = "https://admin.example.com";
const TOKEN = "setup-token-0123456789abcdefghijklmnopqrstuv";

const state = vi.hoisted(() => ({ token: undefined as string | undefined, ownerExists: false, mail: false, signedInByMail: false, ownerReads: 0 }));

vi.mock("@/config/env", () => ({
  env: () => ({
    APP_SECRET: "unit-test-secret-0123456789abcdef",
    APP_ORIGIN: "https://admin.example.com",
    ADMIN_SETUP_TOKEN: state.token,
    BOOTSTRAP_ADMIN_EMAIL: "owner@northstar.example",
  }),
  googleOidcConfig: () => null,
  entraConfig: () => null,
  emailSignInConfig: () => (state.mail ? {} : null),
}));
vi.mock("@/db/client", () => ({ db: {} }));
vi.mock("@/modules/grants/service", () => ({
  activeOwnerExists: async () => {
    state.ownerReads++;
    return state.ownerExists;
  },
}));
// Whether anybody's last sign-in was by the mail sender: what `identities.last_login_method` answers.
vi.mock("@/modules/signin/sign-in-record", () => ({
  someoneLastSignedInBy: async () => state.signedInByMail,
  noteSignedIn: async () => undefined,
}));
const signInWithEmail = vi.fn();
vi.mock("@/modules/signin/email", () => ({ signInWithEmail: (...args: unknown[]) => signInWithEmail(...args) }));
const writeAudit = vi.fn();
vi.mock("@/modules/audit/service", () => ({ writeAudit: (...args: unknown[]) => writeAudit(...args) }));

const route = await import("./route");
const { checkSetupProof } = await import("@/modules/signin/setup-link");

let caller = 0;
/** One request from a caller of its own, so one test's tries never count against another's. */
function open(query: string, ip = `192.0.2.${++caller}`) {
  return route.GET(new Request(`${ORIGIN}/welcome${query}`, { headers: { "x-real-ip": ip } }));
}
/** Everything the response carries: status, every header, the body. */
async function wire(response: Response): Promise<string> {
  return JSON.stringify([response.status, [...response.headers.entries()], await response.text()]);
}

beforeEach(() => {
  Object.assign(state, { token: TOKEN, ownerExists: false, mail: false, signedInByMail: false, ownerReads: 0 });
  signInWithEmail.mockClear();
  writeAudit.mockClear();
});

describe("GET /welcome?token=", () => {
  it("with the right token inside the window, sends the visitor to the confirm page with a proof in a cookie", async () => {
    const response = await open(`?token=${TOKEN}`);
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(`${ORIGIN}/welcome/continue`);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const cookie = response.headers.get("set-cookie")!;
    expect(cookie).toMatch(/^__Host-codefox_admin_setup=[0-9]{13}\.[0-9a-f]{64}; Path=\/; /);
    expect(cookie).toMatch(/; Secure/);
    expect(cookie).toMatch(/; HttpOnly/);
    expect(cookie).toMatch(/; SameSite=lax/i);
    expect(checkSetupProof(decodeURIComponent(cookie.split(";")[0]!.split("=")[1]!))).toBe("ok");
  });

  it("attack: the token is in nothing the response carries: no header, no cookie, no body, no address", async () => {
    const response = await open(`?token=${TOKEN}`);
    expect(await wire(response)).not.toContain(TOKEN);
    // No document at all: there is no page here for a framework to write an address into.
    expect(await (await open(`?token=${TOKEN}`)).text()).toBe("");
  });

  it("attack: prefetch. Fetching the link signs nobody in and records nothing", async () => {
    await open(`?token=${TOKEN}`);
    expect(signInWithEmail).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
    // The only verb is GET: a session is minted by `POST /api/auth/setup` alone.
    expect(Object.keys(route).filter((name) => /^(POST|PUT|PATCH|DELETE)$/.test(name))).toEqual([]);
  });

  it("attack: a wrong, short, missing, empty or repeated token gets one refusal, so it never says which", async () => {
    const wrong = await wire(await open(`?token=${TOKEN.slice(0, -1)}x`));
    for (const query of ["", "?token=", "?token=short", `?token=${TOKEN}x`, `?token=${TOKEN}&token=${TOKEN}`, `?other=${TOKEN}`]) {
      expect(await wire(await open(query))).toBe(wrong);
    }
    expect(wrong).toContain(`${ORIGIN}/welcome/closed`);
    expect(wrong).not.toContain("set-cookie");
    // None of them reached the database.
    expect(state.ownerReads).toBe(0);
  });

  it("attack: a shut window and a console with no link answer exactly as a wrong token does", async () => {
    const wrong = await wire(await open("?token=wrong"));
    Object.assign(state, { ownerExists: true, mail: true, signedInByMail: true });
    expect(await wire(await open(`?token=${TOKEN}`))).toBe(wrong);
    Object.assign(state, { token: undefined, ownerExists: false, mail: false, signedInByMail: false });
    expect(await wire(await open(`?token=${TOKEN}`))).toBe(wrong);
    expect(await wire(await open("?token=undefined"))).toBe(wrong);
  });

  it("an Owner with no way to sign in is let through, so nobody is locked out", async () => {
    state.ownerExists = true;
    expect((await open(`?token=${TOKEN}`)).headers.get("location")).toBe(`${ORIGIN}/welcome/continue`);
  });

  it("lockout: an Owner whose mail sender has signed nobody in is let through too (a mistyped key)", async () => {
    Object.assign(state, { ownerExists: true, mail: true });
    expect((await open(`?token=${TOKEN}`)).headers.get("location")).toBe(`${ORIGIN}/welcome/continue`);
  });

  it("attack: the redirect never follows the request's own host", async () => {
    const response = await route.GET(
      new Request(`https://evil.example/welcome?token=${TOKEN}`, { headers: { host: "evil.example", "x-real-ip": "192.0.2.200" } }),
    );
    expect(response.headers.get("location")).toBe(`${ORIGIN}/welcome/continue`);
  });

  it("attack: guessing. A caller who has asked too often is refused, right token or not", async () => {
    const ip = "192.0.2.250";
    const refused = await wire(await open("?token=wrong"));
    for (let n = 0; n < 20; n++) await open("?token=wrong", ip);
    expect(await wire(await open(`?token=${TOKEN}`, ip))).toBe(refused);
  });
});
