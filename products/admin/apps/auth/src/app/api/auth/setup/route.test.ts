import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `POST /api/auth/setup`, with the real setup-link rule over a stubbed
 * environment, owner check and sign-in. What it pins: a session is minted for
 * the bootstrap address and nobody else, only for a proof this console minted,
 * only inside the window, and the token appears in nothing the route writes.
 */

const ORIGIN = "https://admin.example.com";
const TOKEN = "setup-token-0123456789abcdefghijklmnopqrstuv";
const OWNER = "owner@northstar.example";
const COOKIE = "__Host-codefox_admin_setup";

const state = vi.hoisted(() => ({ ownerExists: false, mail: false, signedInByMail: false }));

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
/** The browser's cookies for one request, and what the route set on the way out. */
const jar = new Map<string, string>();
const cookiesSet: { name: string; value: string; options: Record<string, unknown> }[] = [];
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
    set: (name: string, value: string, options: Record<string, unknown>) => void cookiesSet.push({ name, value, options }),
  }),
}));
vi.mock("@/modules/grants/service", () => ({ activeOwnerExists: async () => state.ownerExists }));
// Whether anybody's last sign-in was by the mail sender: what `identities.last_login_method` answers.
vi.mock("@/modules/signin/sign-in-record", () => ({
  someoneLastSignedInBy: async () => state.signedInByMail,
  noteSignedIn: async () => undefined,
}));
vi.mock("@/modules/audit/service", () => ({ writeAudit: async () => undefined }));
const setIdentityName = vi.fn(async (..._args: unknown[]) => undefined);
vi.mock("@/modules/identities/service", () => ({ setIdentityName: (...args: unknown[]) => setIdentityName(...args) }));
const signInWithEmail = vi.fn();
vi.mock("@/modules/signin/email", () => ({ signInWithEmail: (...args: unknown[]) => signInWithEmail(...args) }));
const createSession = vi.fn(async (..._args: unknown[]) => "session-token");
vi.mock("@/modules/sessions/service", () => ({ createSession: (...args: unknown[]) => createSession(...args) }));
const setSessionCookie = vi.fn(async (..._args: unknown[]) => undefined);
vi.mock("@/lib/session", () => ({ setSessionCookie: (...args: unknown[]) => setSessionCookie(...args) }));

const route = await import("./route");
const { mintSetupProof } = await import("@/modules/signin/setup-link");

const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

let caller = 0;
/** A post holding `proof` as its cookie, from a caller of its own so one test's tries never count against another's. */
function post(proof: string | null, body: Record<string, string> = {}, ip = `198.51.100.${++caller}`) {
  jar.clear();
  if (proof !== null) jar.set(COOKIE, proof);
  return route.POST(
    new Request(`${ORIGIN}/api/auth/setup`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", "x-real-ip": ip, "x-forwarded-for": ip, "user-agent": "unit" },
      body: new URLSearchParams(body).toString(),
    }),
  );
}

beforeEach(() => {
  Object.assign(state, { ownerExists: false, mail: false, signedInByMail: false });
  cookiesSet.length = 0;
  signInWithEmail.mockReset();
  signInWithEmail.mockResolvedValue({ ok: true, identity: { id: "idn_owner", email: OWNER }, role: "owner", bootstrapped: true });
  createSession.mockClear();
  setSessionCookie.mockClear();
  setIdentityName.mockClear();
  warn.mockClear();
});
afterEach(() => {
  expect(JSON.stringify([warn.mock.calls, createSession.mock.calls, signInWithEmail.mock.calls, cookiesSet])).not.toContain(TOKEN);
});

describe("POST /api/auth/setup", () => {
  it("attack: prefetch. The route answers no GET, so a fetched link can sign nobody in", () => {
    expect(Object.keys(route).filter((name) => /^(GET|HEAD|PUT|PATCH|DELETE)$/.test(name))).toEqual([]);
  });

  it("signs the bootstrap address in for a proof this console minted, and goes home", async () => {
    const response = await post(mintSetupProof());
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(`${ORIGIN}/`);
    expect(signInWithEmail).toHaveBeenCalledExactlyOnceWith({}, OWNER);
    expect(createSession).toHaveBeenCalledExactlyOnceWith({}, "idn_owner", expect.objectContaining({ userAgent: "unit" }));
    expect(setSessionCookie).toHaveBeenCalledExactlyOnceWith("session-token");
  });

  // Soft-launch test: with no name the Owner was "owner" (their address's local part) in every rail.
  it("names the signed-in Owner what they typed on the confirm page, and nobody else", async () => {
    await post(mintSetupProof(), { name: "Olivia Owner", identity: "idn_other" });
    expect(setIdentityName).toHaveBeenCalledExactlyOnceWith({}, "idn_owner", "Olivia Owner", "idn_owner");
    expect(createSession).toHaveBeenCalledOnce();
  });

  it("a blank name, or one the account refuses, leaves the name alone and still signs in", async () => {
    await post(mintSetupProof(), { name: "  " });
    expect(setIdentityName).not.toHaveBeenCalled();
    setIdentityName.mockRejectedValueOnce(new Error("invalid_name"));
    const response = await post(mintSetupProof(), { name: "x".repeat(500) });
    expect(response.headers.get("location")).toBe(`${ORIGIN}/`);
    expect(createSession).toHaveBeenCalledTimes(2);
  });

  it("names nobody when the sign-in is refused", async () => {
    signInWithEmail.mockResolvedValue({ ok: false, refusal: "identity_suspended", detail: "suspended" });
    await post(mintSetupProof(), { name: "Olivia Owner" });
    expect(setIdentityName).not.toHaveBeenCalled();
  });

  it("spends the proof: its cookie is cleared whatever is decided", async () => {
    await post(mintSetupProof());
    await post("0".repeat(64));
    expect(cookiesSet).toEqual([
      { name: COOKIE, value: "", options: expect.objectContaining({ maxAge: 0, httpOnly: true, path: "/" }) },
      { name: COOKIE, value: "", options: expect.objectContaining({ maxAge: 0, httpOnly: true, path: "/" }) },
    ]);
  });

  it("attack: a post that names another address still signs in only the bootstrap one", async () => {
    await post(mintSetupProof(), { email: "intruder@evil.example", identity: "idn_other", next: "https://evil.example" });
    expect(signInWithEmail).toHaveBeenCalledExactlyOnceWith({}, OWNER);
    expect(createSession.mock.calls[0]![1]).toBe("idn_owner");
  });

  it("attack: no proof, a forged one, the token in its place, or a proof sent in the form: refused, and no session", async () => {
    const good = mintSetupProof()!;
    const pushedOut = `${Number(good.split(".")[0]) + 60_000}.${good.split(".")[1]}`;
    for (const proof of [null, "", `9999999999999.${"0".repeat(64)}`, TOKEN, pushedOut]) {
      const response = await post(proof);
      expect(response.status).toBe(303);
      expect(response.headers.get("location")).toBe(`${ORIGIN}/welcome/closed`);
    }
    // The cookie is the only place a proof is read from: one in the body, or the token there, opens nothing.
    const bodies: Record<string, string>[] = [{ proof: good }, { token: TOKEN }, { [COOKIE]: good }];
    for (const body of bodies) {
      expect((await post(null, body)).headers.get("location")).toBe(`${ORIGIN}/welcome/closed`);
    }
    expect(signInWithEmail).not.toHaveBeenCalled();
    expect(createSession).not.toHaveBeenCalled();
    expect(setSessionCookie).not.toHaveBeenCalled();
  });

  it("attack: a confirm page left open while the window shut signs nobody in", async () => {
    const minted = mintSetupProof();
    Object.assign(state, { ownerExists: true, mail: true, signedInByMail: true });
    const response = await post(minted);
    expect(response.headers.get("location")).toBe(`${ORIGIN}/welcome/closed`);
    expect(signInWithEmail).not.toHaveBeenCalled();
    expect(createSession).not.toHaveBeenCalled();
  });

  it("lockout: an Owner whose mail sender has signed nobody in is signed in (a mistyped key)", async () => {
    Object.assign(state, { ownerExists: true, mail: true });
    const response = await post(mintSetupProof());
    expect(response.headers.get("location")).toBe(`${ORIGIN}/`);
    expect(signInWithEmail).toHaveBeenCalledExactlyOnceWith({}, OWNER);
    expect(createSession).toHaveBeenCalledOnce();
  });

  it("a proof that lapsed says the page sat open too long, and signs nobody in", async () => {
    const response = await post(mintSetupProof(Date.now() - 11 * 60_000));
    expect(response.headers.get("location")).toBe(`${ORIGIN}/welcome/closed?expired=1`);
    expect(createSession).not.toHaveBeenCalled();
  });

  it("a refusal from the sign-in goes to the sign-in page with its code, and the log holds the code alone", async () => {
    signInWithEmail.mockResolvedValue({ ok: false, refusal: "identity_suspended", detail: `${OWNER} is suspended.` });
    const response = await post(mintSetupProof());
    expect(response.headers.get("location")).toBe(`${ORIGIN}/signin?refused=identity_suspended`);
    expect(createSession).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledExactlyOnceWith("[signin] setup link refused identity_suspended");
  });

  it("attack: the redirect never follows the request's own host", async () => {
    jar.clear();
    jar.set(COOKIE, mintSetupProof()!);
    const response = await route.POST(
      new Request("https://evil.example/api/auth/setup", {
        method: "POST",
        headers: { host: "evil.example", "x-real-ip": "198.51.100.200" },
      }),
    );
    expect(response.headers.get("location")).toBe(`${ORIGIN}/`);
  });

  it("attack: guessing. After twenty posts from one address, even a good proof is refused", async () => {
    const ip = "198.51.100.250";
    for (let n = 0; n < 20; n++) await post("0".repeat(64), {}, ip);
    const response = await post(mintSetupProof(), {}, ip);
    expect(response.headers.get("location")).toBe(`${ORIGIN}/welcome/closed`);
    expect(createSession).not.toHaveBeenCalled();
  });
});
