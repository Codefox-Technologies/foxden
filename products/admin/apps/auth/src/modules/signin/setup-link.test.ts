import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The setup link's rule, with everything it reads stubbed: the environment, the
 * owner check and the mailed link's sign-in. Each refusal names the attack it
 * stops.
 */

const TOKEN = "setup-token-0123456789abcdefghijklmnopqrstuv";
const OWNER = "owner@northstar.example";

const state = vi.hoisted(() => ({
  token: undefined as string | undefined,
  bootstrap: undefined as string | undefined,
  google: false,
  entra: false,
  mail: false,
  ownerExists: false,
  ownerReads: 0,
  /** The ways somebody's most recent sign-in used: what `identities.last_login_method` holds. */
  lastSignedInBy: [] as string[],
  usedReads: 0,
  origin: "https://admin.example.com",
  compared: [] as [unknown, unknown][],
}));

vi.mock("@/config/env", () => ({
  env: () => ({
    APP_SECRET: "unit-test-secret-0123456789abcdef",
    APP_ORIGIN: state.origin,
    ADMIN_SETUP_TOKEN: state.token,
    BOOTSTRAP_ADMIN_EMAIL: state.bootstrap,
  }),
  googleOidcConfig: () => (state.google ? {} : null),
  entraConfig: () => (state.entra ? {} : null),
  emailSignInConfig: () => (state.mail ? {} : null),
}));
vi.mock("@/common/crypto", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/common/crypto")>();
  return {
    ...actual,
    safeEqual: (a: string, b: string) => {
      state.compared.push([a, b]);
      return actual.safeEqual(a, b);
    },
  };
});
vi.mock("@/modules/grants/service", () => ({
  activeOwnerExists: async () => {
    state.ownerReads++;
    return state.ownerExists;
  },
}));
const noteSignedIn = vi.fn(async (..._args: unknown[]) => undefined);
vi.mock("./sign-in-record", () => ({
  // The real question, asked of the stand-in record: was anybody's last sign-in by one of these ways?
  someoneLastSignedInBy: async (_db: unknown, ways: readonly string[]) => {
    state.usedReads++;
    return state.lastSignedInBy.some((way) => ways.includes(way));
  },
  noteSignedIn: (...args: unknown[]) => noteSignedIn(...args),
}));
const signInWithEmail = vi.fn();
vi.mock("./email", () => ({ signInWithEmail: (...args: unknown[]) => signInWithEmail(...args) }));
const writeAudit = vi.fn(async (..._args: unknown[]) => undefined);
vi.mock("@/modules/audit/service", () => ({ writeAudit: (...args: unknown[]) => writeAudit(...args) }));

const link = await import("./setup-link");
const db = {} as never;

const logs = ["log", "info", "warn", "error", "debug"] as const;
const spies = logs.map((name) => vi.spyOn(console, name).mockImplementation(() => undefined));
/** Everything written to the console and to the audit log, as one string. */
const written = () =>
  JSON.stringify([...spies.flatMap((spy) => spy.mock.calls), ...writeAudit.mock.calls, ...signInWithEmail.mock.calls, ...noteSignedIn.mock.calls]);

beforeEach(() => {
  Object.assign(state, {
    token: TOKEN, bootstrap: OWNER, google: false, entra: false, mail: false, ownerExists: false, ownerReads: 0, compared: [],
    lastSignedInBy: [], usedReads: 0,
    origin: "https://admin.example.com",
  });
  signInWithEmail.mockReset();
  signInWithEmail.mockResolvedValue({ ok: true, identity: { id: "idn_owner", email: OWNER }, role: "owner", bootstrapped: true });
  writeAudit.mockClear();
  noteSignedIn.mockClear();
  for (const spy of spies) spy.mockClear();
});
afterEach(() => {
  // Whatever a test did, nothing may have written the token anywhere.
  expect(written()).not.toContain(TOKEN);
});

describe("the window", () => {
  it("is open with no Owner, and with an Owner but no way to sign in", () => {
    expect(link.setupWindowOpen({ ownerExists: false, wayInConfigured: true, wayInUsed: true })).toBe(true);
    expect(link.setupWindowOpen({ ownerExists: false, wayInConfigured: false, wayInUsed: false })).toBe(true);
    expect(link.setupWindowOpen({ ownerExists: true, wayInConfigured: false, wayInUsed: false })).toBe(true);
  });

  it("lockout: is open with an Owner and a way to sign in that nobody has got in by", () => {
    // A mail sender saved with a mistyped key is configured, and signs nobody in (F36).
    expect(link.setupWindowOpen({ ownerExists: true, wayInConfigured: true, wayInUsed: false })).toBe(true);
  });

  it("is shut once an Owner exists and somebody has signed in by a way that is configured", () => {
    expect(link.setupWindowOpen({ ownerExists: true, wayInConfigured: true, wayInUsed: true })).toBe(false);
  });

  it("counts a Google client, a Microsoft app or a mail sender, each alone, as a way to sign in", () => {
    expect(link.signInWayConfigured()).toBe(false);
    for (const way of ["google", "entra", "mail"] as const) {
      Object.assign(state, { google: false, entra: false, mail: false, [way]: true });
      expect(link.signInWayConfigured()).toBe(true);
    }
    Object.assign(state, { google: true, entra: true, mail: true });
    expect(link.signInWaysConfigured()).toEqual(["google", "entra", "email"]);
  });
});

describe("setupLinkStillOpen", () => {
  it("no Owner yet: open, whatever is configured", async () => {
    state.mail = true;
    expect(await link.setupLinkStillOpen(db)).toBe(true);
  });

  it("an Owner, a way to sign in and somebody who signed in by it: shut", async () => {
    Object.assign(state, { ownerExists: true, google: true, lastSignedInBy: ["google"] });
    expect(await link.setupLinkStillOpen(db)).toBe(false);
  });

  it("lockout: an Owner and a mail sender nobody has signed in by: open, so a mistyped key locks nobody out", async () => {
    // The Owner came in on the setup link, saved a sender and signed out. The sender has sent nobody in.
    Object.assign(state, { ownerExists: true, mail: true, lastSignedInBy: ["setup_link"] });
    expect(await link.setupLinkStillOpen(db)).toBe(true);
    // The first mailed link that is used shuts it.
    state.lastSignedInBy = ["email"];
    expect(await link.setupLinkStillOpen(db)).toBe(false);
  });

  it("lockout: a way that was used and is no longer configured does not shut it", async () => {
    // Everybody signed in with Google; Google was then replaced by a mail sender that has sent nobody in.
    Object.assign(state, { ownerExists: true, mail: true, lastSignedInBy: ["google"] });
    expect(await link.setupLinkStillOpen(db)).toBe(true);
    // With Google still set up beside it, the way that works is still there: shut.
    state.google = true;
    expect(await link.setupLinkStillOpen(db)).toBe(false);
  });

  it("no Owner yet: who has signed in is not read", async () => {
    Object.assign(state, { mail: true, lastSignedInBy: ["email"] });
    expect(await link.setupLinkStillOpen(db)).toBe(true);
    expect(state.usedReads).toBe(0);
  });

  it("an Owner but no way to sign in: open, so nobody is locked out", async () => {
    state.ownerExists = true;
    expect(await link.setupLinkStillOpen(db)).toBe(true);
    // Already decided by the configuration: the database is not asked.
    expect(state.ownerReads).toBe(0);
    expect(state.usedReads).toBe(0);
  });

  it("no setup token, or no bootstrap address: there is no link to be open", async () => {
    state.token = undefined;
    expect(await link.setupLinkStillOpen(db)).toBe(false);
    Object.assign(state, { token: TOKEN, bootstrap: undefined });
    expect(await link.setupLinkStillOpen(db)).toBe(false);
    expect(link.setupLinkAddress()).toBeNull();
  });
});

describe("setupTokenMatches", () => {
  it("opens for exactly the configured token", () => {
    expect(link.setupTokenMatches(TOKEN)).toBe(true);
  });

  it("attack: a wrong, short, longer or empty token is refused", () => {
    expect(link.setupTokenMatches(`${TOKEN.slice(0, -1)}x`)).toBe(false);
    expect(link.setupTokenMatches(TOKEN.slice(0, 31))).toBe(false);
    expect(link.setupTokenMatches(TOKEN.slice(0, 8))).toBe(false);
    expect(link.setupTokenMatches(`${TOKEN}x`)).toBe(false);
    expect(link.setupTokenMatches(TOKEN.toUpperCase())).toBe(false);
    expect(link.setupTokenMatches("")).toBe(false);
  });

  it("attack: a token that is missing or repeated in the address is refused", () => {
    expect(link.setupTokenMatches(undefined)).toBe(false);
    expect(link.setupTokenMatches(null)).toBe(false);
    expect(link.setupTokenMatches([TOKEN])).toBe(false);
    expect(link.setupTokenMatches([TOKEN, TOKEN])).toBe(false);
  });

  it("attack: with no token configured nothing matches, not even nothing", () => {
    state.token = undefined;
    for (const given of ["", "undefined", "null", TOKEN, undefined]) expect(link.setupTokenMatches(given)).toBe(false);
  });

  it("attack: timing. The comparison runs over two digests of one length, never over the token", () => {
    for (const guess of [TOKEN, "x", TOKEN.slice(0, 20), `${TOKEN}${TOKEN}`]) link.setupTokenMatches(guess);
    expect(state.compared).toHaveLength(4);
    for (const [a, b] of state.compared) {
      expect(a).toMatch(/^[0-9a-f]{64}$/);
      expect(b).toMatch(/^[0-9a-f]{64}$/);
    }
    expect(JSON.stringify(state.compared)).not.toContain(TOKEN);
  });
});

describe("the proof that stands in for the token", () => {
  const NOW = 1_800_000_000_000;
  /** A proof as its two halves: the expiry and the digest. */
  const halves = (proof: string) => proof.split(".") as [string, string];

  it("is accepted for ten minutes and says so when it has lapsed", () => {
    const minted = link.mintSetupProof(NOW)!;
    expect(link.checkSetupProof(minted, NOW)).toBe("ok");
    expect(link.checkSetupProof(minted, NOW + 9 * 60_000)).toBe("ok");
    expect(link.checkSetupProof(minted, NOW + 10 * 60_000)).toBe("expired");
  });

  it("is not the token, and does not contain it", () => {
    const minted = link.mintSetupProof(NOW)!;
    expect(minted).toMatch(/^[0-9]{13}\.[0-9a-f]{64}$/);
    expect(minted).not.toContain(TOKEN);
  });

  it("attack: the token itself is not a proof", () => {
    expect(link.checkSetupProof(TOKEN, NOW)).toBe("invalid");
    expect(link.checkSetupProof(`${NOW + 60_000}.${TOKEN}`, NOW)).toBe("invalid");
  });

  it("attack: a proof's expiry cannot be pushed out", () => {
    const [expires, digest] = halves(link.mintSetupProof(NOW)!);
    expect(link.checkSetupProof(`${Number(expires) + 1}.${digest}`, NOW)).toBe("invalid");
    expect(link.checkSetupProof(`9999999999999999.${digest}`, NOW)).toBe("invalid");
  });

  it("attack: a forged, malformed or missing proof is invalid, never expired", () => {
    const [expires, digest] = halves(link.mintSetupProof(NOW)!);
    expect(link.checkSetupProof(`${expires}.${"0".repeat(64)}`, NOW)).toBe("invalid");
    expect(link.checkSetupProof(`soon.${digest}`, NOW)).toBe("invalid");
    expect(link.checkSetupProof(`1.${digest}`, NOW)).toBe("invalid");
    expect(link.checkSetupProof(digest, NOW)).toBe("invalid");
    expect(link.checkSetupProof(`${expires}.${digest}.extra`, NOW)).toBe("invalid");
    expect(link.checkSetupProof("", NOW)).toBe("invalid");
    expect(link.checkSetupProof(undefined, NOW)).toBe("invalid");
    expect(link.checkSetupProof(null, NOW)).toBe("invalid");
    // An old expiry with a made-up digest is not told it merely lapsed.
    expect(link.checkSetupProof(`${NOW - 60_000}.${"0".repeat(64)}`, NOW)).toBe("invalid");
  });

  it("attack: a proof minted under another token stops working when the token changes", () => {
    const minted = link.mintSetupProof(NOW)!;
    state.token = "another-setup-token-0123456789abcdefghijklmn";
    expect(link.checkSetupProof(minted, NOW)).toBe("invalid");
  });

  it("is not minted, and nothing is accepted, when there is no link", () => {
    const minted = link.mintSetupProof(NOW)!;
    state.token = undefined;
    expect(link.mintSetupProof(NOW)).toBeNull();
    expect(link.checkSetupProof(minted, NOW)).toBe("invalid");
  });

  it("travels in a cookie no script can read and no other site's form can send", () => {
    state.origin = "https://admin.example.com";
    expect(link.setupProofCookieName()).toBe("__Host-codefox_admin_setup");
    expect(link.setupProofCookieOptions()).toEqual({ httpOnly: true, sameSite: "lax", secure: true, path: "/", maxAge: 3600 });
    // Over plain http (local development) the `__Host-` prefix cannot hold, so it is not claimed.
    state.origin = "http://localhost:3000";
    expect(link.setupProofCookieName()).toBe("codefox_admin_setup");
    expect(link.setupProofCookieOptions().secure).toBe(false);
  });
});

describe("signInWithSetupLink", () => {
  it("signs in the bootstrap address through the mailed link's path, and records it", async () => {
    const result = await link.signInWithSetupLink(db);
    expect(result).toMatchObject({ ok: true, identity: { id: "idn_owner" } });
    expect(signInWithEmail).toHaveBeenCalledExactlyOnceWith(db, OWNER);
    expect(writeAudit).toHaveBeenCalledExactlyOnceWith(db, {
      actorIdentityId: "idn_owner",
      action: "console.setup_link_used",
      entityType: "identity",
      entityId: "idn_owner",
      after: { openBecause: "no Owner yet", firstOwner: true },
    });
  });

  it("is recorded as the setup link's sign-in, never as a mailed link's: it must not shut its own window", async () => {
    state.mail = true;
    await link.signInWithSetupLink(db);
    expect(noteSignedIn).toHaveBeenCalledExactlyOnceWith(db, "idn_owner", "setup_link");
  });

  it("attack: it never signs in any address but the bootstrap one", async () => {
    // The function takes no address at all: nothing a request carries can name one.
    expect(link.signInWithSetupLink).toHaveLength(1);
    state.bootstrap = "  Owner@Northstar.Example ";
    await link.signInWithSetupLink(db);
    await link.signInWithSetupLink(db);
    expect(signInWithEmail.mock.calls.map((call) => call[1])).toEqual([OWNER, OWNER]);
    // Console access is required, as for a mailed link: never the identity-only form.
    expect(signInWithEmail.mock.calls.every((call) => call.length === 2)).toBe(true);
  });

  it("attack: once an Owner exists and somebody has signed in by a configured way, it signs nobody in", async () => {
    Object.assign(state, { ownerExists: true, mail: true, lastSignedInBy: ["email"] });
    expect(await link.signInWithSetupLink(db)).toEqual({ ok: false, refusal: "setup_link_closed" });
    expect(signInWithEmail).not.toHaveBeenCalled();
    expect(writeAudit).not.toHaveBeenCalled();
    expect(noteSignedIn).not.toHaveBeenCalled();
  });

  it("lockout: an Owner whose only way in has never worked gets back in, and the record says why", async () => {
    Object.assign(state, { ownerExists: true, mail: true, lastSignedInBy: ["setup_link"] });
    signInWithEmail.mockResolvedValue({ ok: true, identity: { id: "idn_owner", email: OWNER }, role: "owner", bootstrapped: false });
    expect(await link.signInWithSetupLink(db)).toMatchObject({ ok: true });
    expect(writeAudit.mock.calls[0]![1]).toMatchObject({
      after: { openBecause: "nobody has signed in another way yet", firstOwner: false },
    });
  });

  it("an Owner locked out with no way to sign in gets back in, and the record says why", async () => {
    state.ownerExists = true;
    signInWithEmail.mockResolvedValue({ ok: true, identity: { id: "idn_owner", email: OWNER }, role: "owner", bootstrapped: false });
    expect(await link.signInWithSetupLink(db)).toMatchObject({ ok: true });
    expect(writeAudit.mock.calls[0]![1]).toMatchObject({
      after: { openBecause: "no way to sign in is set up", firstOwner: false },
    });
  });

  it("attack: with no token or no bootstrap address configured it signs nobody in", async () => {
    state.token = undefined;
    expect(await link.signInWithSetupLink(db)).toEqual({ ok: false, refusal: "setup_link_closed" });
    Object.assign(state, { token: TOKEN, bootstrap: undefined });
    expect(await link.signInWithSetupLink(db)).toEqual({ ok: false, refusal: "setup_link_closed" });
    expect(signInWithEmail).not.toHaveBeenCalled();
  });

  it("a refusal from the sign-in itself passes through, and nothing is recorded as used", async () => {
    signInWithEmail.mockResolvedValue({ ok: false, refusal: "identity_suspended", detail: "this identity is suspended." });
    expect(await link.signInWithSetupLink(db)).toMatchObject({ ok: false, refusal: "identity_suspended" });
    expect(writeAudit).not.toHaveBeenCalled();
    expect(noteSignedIn).not.toHaveBeenCalled();
  });
});

describe("the limit", () => {
  const from = (ip: string) => new Request("https://admin.example/welcome", { headers: { "x-real-ip": ip } });

  it("attack: guessing. The twenty-first try from one address in ten minutes is refused", () => {
    const now = 1_800_000_000_000;
    for (let n = 0; n < 20; n++) expect(link.setupAttemptLimited(from("203.0.113.7"), now + n)).toBe(false);
    expect(link.setupAttemptLimited(from("203.0.113.7"), now + 21)).toBe(true);
    // Another caller is not held back by it, and the first is let in again later.
    expect(link.setupAttemptLimited(from("203.0.113.8"), now + 22)).toBe(false);
    expect(link.setupAttemptLimited(from("203.0.113.7"), now + 10 * 60_000 + 1)).toBe(false);
  });

  it("reads the address a page's headers carry as it reads a request's", () => {
    const now = 1_900_000_000_000;
    const bag = { get: (name: string) => (name === "x-real-ip" ? "203.0.113.9" : null) };
    for (let n = 0; n < 20; n++) link.setupAttemptLimited(bag, now);
    expect(link.setupAttemptLimited(from("203.0.113.9"), now)).toBe(true);
  });
});
