import "../support/pin-terminal.ts";
import { describe, expect, test } from "bun:test";
import { run as login } from "../../src/commands/login.ts";
import { resolveCapabilities } from "../../src/term/capabilities.ts";
import { run as logout } from "../../src/commands/logout.ts";
import { credentialsPath, readCredentials } from "../../src/auth/credentials.ts";
import { FakeFs, FakeRunner } from "../support/fake-runner.ts";

const ISSUER = "https://admin.test";
const ENV = { HOME: "/home/mo", HOSTNAME: "laptop" } as Record<string, string | undefined>;
const PIPE = resolveCapabilities({ argv: [], env: {}, isTTY: false });
const CRED_PATH = "/home/mo/.config/foxden/credentials.json";

interface Reply {
  status: number;
  body: unknown;
}

/** A fetch answering from a scripted queue per path: a command that polls one time
 * too many fails loudly rather than hanging. */
function fakeFetch(script: Record<string, Reply[]>) {
  const calls: { url: string; body: unknown; auth?: string }[] = [];
  const impl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const path = new URL(url).pathname;
    const queue = script[path];
    if (!queue || queue.length === 0) throw new Error(`unscripted request to ${path}`);
    const auth = (init?.headers as Record<string, string> | undefined)?.Authorization;
    calls.push({
      url,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
      ...(auth ? { auth } : {}),
    });
    const reply = queue.shift()!;
    // Status 0 is the network dropping the request: fetch rejects, nothing answers.
    if (reply.status === 0) throw new TypeError("fetch failed");
    return new Response(JSON.stringify(reply.body), {
      status: reply.status,
      headers: { "Content-Type": "application/json" },
    });
  }) as unknown as typeof fetch;
  return { impl, calls, script };
}

function deviceCodeReply(): Reply {
  return {
    status: 200,
    body: {
      device_code: "dev-secret",
      user_code: "BCDF-GHJK",
      verification_uri: `${ISSUER}/device`,
      verification_uri_complete: `${ISSUER}/device?code=BCDF-GHJK`,
      expires_in: 600,
      interval: 5,
    },
  };
}

const noSleep = async () => {};

describe("credentials file", () => {
  test("lives under XDG_CONFIG_HOME when set, ~/.config otherwise", () => {
    expect(credentialsPath({ HOME: "/home/mo" })).toBe(CRED_PATH);
    expect(credentialsPath({ HOME: "/home/mo", XDG_CONFIG_HOME: "/tmp/cfg" })).toBe(
      "/tmp/cfg/foxden/credentials.json",
    );
  });

  test("a corrupt or hand-edited file reads as signed out, not as an error", async () => {
    const fs = new FakeFs();
    fs.seed(CRED_PATH, "{not json");
    expect(await readCredentials(fs, ENV, PIPE)).toBeNull();
    fs.seed(CRED_PATH, JSON.stringify({ issuer: ISSUER }));
    expect(await readCredentials(fs, ENV, PIPE)).toBeNull();
  });
});

/** A token-endpoint approval. */
const approved = (token: string, extra: Record<string, unknown> = {}): Reply => ({
  status: 200,
  body: { access_token: token, expires_in: 60, identity: { email: "a@b.c" }, ...extra },
});
/** `foxden login --issuer … --no-browser` against `script`, on `fs`. */
function signIn(fs: FakeFs, script: Record<string, Reply[]>, over: Record<string, unknown> = {}) {
  const fetched = fakeFetch(script);
  const code = login(["--issuer", ISSUER, "--no-browser"], { fs, runner: new FakeRunner([]), fetchImpl: fetched.impl, env: ENV, sleep: noSleep, ...over });
  return { code, calls: fetched.calls };
}

describe("foxden login", () => {
  test("polls until approved, then saves the token 0600", async () => {
    const fs = new FakeFs();
    const { code } = signIn(fs, {
      "/api/device/code": [deviceCodeReply()],
      "/api/device/token": [
        { status: 400, body: { error: "authorization_pending" } },
        approved("cli-token", { token_type: "Bearer", expires_in: 2_592_000, identity: { id: "idn_1", email: "ty@codefox.ai" } }),
      ],
    });
    expect(await code).toBe(0);
    expect(await readCredentials(fs, ENV, PIPE)).toEqual({
      token: "cli-token",
      issuer: ISSUER,
      email: "ty@codefox.ai",
      expiresAt: expect.any(String),
    });
    // A bearer credential: owner-only, written atomically so a crash leaves no half token.
    expect(fs.modeOf(CRED_PATH)).toBe(0o600);
    expect(fs.atomicWrites).toContain(CRED_PATH);
  });

  test("sends the hostname as the token's label, so it can be recognised later", async () => {
    const { code, calls } = signIn(new FakeFs(), { "/api/device/code": [deviceCodeReply()], "/api/device/token": [approved("t")] });
    await code;
    const poll = calls.find((c) => c.url.endsWith("/api/device/token"));
    expect((poll?.body as { label?: string }).label).toBe("laptop");
  });

  test("backs off on slow_down instead of hammering", async () => {
    const waits: number[] = [];
    await signIn(
      new FakeFs(),
      { "/api/device/code": [deviceCodeReply()], "/api/device/token": [{ status: 400, body: { error: "slow_down" } }, approved("t")] },
      { sleep: async (ms: number) => void waits.push(ms) },
    ).code;
    // RFC 8628 §3.5: five seconds added to the interval, and kept.
    expect(waits).toEqual([5_000, 10_000]);
  });

  test.each(["access_denied", "expired_token"])("%p fails, and writes no credential", async (error) => {
    const fs = new FakeFs();
    expect(await signIn(fs, { "/api/device/code": [deviceCodeReply()], "/api/device/token": [{ status: 400, body: { error } }] }).code).toBe(1);
    expect(await readCredentials(fs, ENV, PIPE)).toBeNull();
  });

  test("a live token short-circuits — no new code is requested", async () => {
    const fs = new FakeFs();
    fs.seed(CRED_PATH, JSON.stringify({ token: "old", issuer: ISSUER, email: "ty@codefox.ai", expiresAt: "" }));
    const { code, calls } = signIn(fs, { "/api/cli/whoami": [{ status: 200, body: { identity: { email: "ty@codefox.ai" } } }] });
    expect(await code).toBe(0);
    expect(calls).toHaveLength(1);
  });

  test("a revoked token does not block a fresh sign-in", async () => {
    const fs = new FakeFs();
    fs.seed(CRED_PATH, JSON.stringify({ token: "revoked", issuer: ISSUER, email: "", expiresAt: "" }));
    const { code } = signIn(fs, {
      "/api/cli/whoami": [{ status: 401, body: { error: "unauthorized" } }],
      "/api/device/code": [deviceCodeReply()],
      "/api/device/token": [approved("new")],
    });
    expect(await code).toBe(0);
    expect((await readCredentials(fs, ENV, PIPE))?.token).toBe("new");
  });

  test("a build that names no default console refuses to guess one, and asks nobody (FL-33)", async () => {
    const fetched = fakeFetch({});
    const code = await login(["--no-browser"], { fs: new FakeFs(), runner: new FakeRunner([]), fetchImpl: fetched.impl, env: ENV, sleep: noSleep });
    expect(code).toBe(2);
    expect(fetched.calls).toEqual([]);
  });

  test("refuses under sudo rather than writing the token into root's home", async () => {
    const original = process.getuid;
    // Replacing a builtin for the one refusal keeping a token out of root's home.
    process.getuid = () => 0;
    try {
      expect(await signIn(new FakeFs(), {}, { env: { ...ENV, SUDO_USER: "mo" } }).code).toBe(2);
    } finally {
      process.getuid = original;
    }
  });
});

describe("foxden login rides out a dropped connection", () => {
  const issued: Reply = { status: 200, body: { access_token: "t", expires_in: 60, identity: { email: "a@b.c" } } };
  /** A clock that only the sleeps move, so a ten-minute code runs out in no time. */
  function clock() {
    let t = 0;
    const waits: number[] = [];
    return {
      waits,
      now: () => t,
      sleep: async (ms: number) => {
        waits.push(ms);
        t += ms;
      },
    };
  }

  test("an unreachable issuer and a 5xx mid-poll keep polling, and the sign-in still lands", async () => {
    const fs = new FakeFs();
    const c = clock();
    const fetchImpl = fakeFetch({
      "/api/device/code": [deviceCodeReply()],
      "/api/device/token": [
        { status: 400, body: { error: "authorization_pending" } },
        { status: 0, body: null },
        { status: 502, body: {} },
        { status: 503, body: {} },
        { status: 400, body: { error: "authorization_pending" } },
        issued,
      ],
    });
    const code = await login(["--issuer", ISSUER, "--no-browser"], {
      fs,
      runner: new FakeRunner([]),
      fetchImpl: fetchImpl.impl,
      env: ENV,
      sleep: c.sleep,
      now: c.now,
    });
    expect(code).toBe(0);
    expect((await readCredentials(fs, ENV, PIPE))?.token).toBe("t");
    // The 5 s interval, then the interval plus a backoff that doubles while the
    // issuer stays away, and back to the interval once it answers again.
    expect(c.waits).toEqual([5_000, 5_000, 10_000, 15_000, 25_000, 5_000]);
  });

  test("the backoff is capped, and an issuer that never comes back ends at the code's deadline", async () => {
    const c = clock();
    const fetchImpl = fakeFetch({
      "/api/device/code": [deviceCodeReply()],
      "/api/device/token": Array.from({ length: 100 }, () => ({ status: 0, body: null })),
    });
    const code = await login(["--issuer", ISSUER, "--no-browser"], {
      fs: new FakeFs(),
      runner: new FakeRunner([]),
      fetchImpl: fetchImpl.impl,
      env: ENV,
      sleep: c.sleep,
      now: c.now,
    });
    expect(code).toBe(1);
    expect(Math.max(...c.waits)).toBe(5_000 + 30_000);
    // Polled through the whole ten-minute window, not abandoned on the first drop.
    expect(c.waits.reduce((a, b) => a + b, 0)).toBeGreaterThanOrEqual(600_000);
  });

  test("a 4xx that is not RFC 8628's vocabulary is still a refusal, not a blip", async () => {
    const fs = new FakeFs();
    const c = clock();
    const fetchImpl = fakeFetch({
      "/api/device/code": [deviceCodeReply()],
      "/api/device/token": [{ status: 400, body: { error: "invalid_grant" } }],
    });
    const code = await login(["--issuer", ISSUER, "--no-browser"], {
      fs,
      runner: new FakeRunner([]),
      fetchImpl: fetchImpl.impl,
      env: ENV,
      sleep: c.sleep,
      now: c.now,
    });
    expect(code).toBe(1);
    expect(c.waits).toEqual([5_000]);
    expect(await readCredentials(fs, ENV, PIPE)).toBeNull();
  });
});

describe("foxden logout", () => {
  test("revokes server-side and removes the file", async () => {
    const fs = new FakeFs();
    fs.seed(CRED_PATH, JSON.stringify({ token: "t", issuer: ISSUER, email: "", expiresAt: "" }));
    const fetchImpl = fakeFetch({ "/api/cli/logout": [{ status: 204, body: {} }] });

    expect(await logout([], { fs, fetchImpl: fetchImpl.impl, env: ENV })).toBe(0);
    expect(fetchImpl.calls[0]?.auth).toBe("Bearer t");
    expect(fs.unlinked).toContain(CRED_PATH);
    expect(await readCredentials(fs, ENV, PIPE)).toBeNull();
  });

  test("still forgets the token when the issuer is unreachable", async () => {
    const fs = new FakeFs();
    fs.seed(CRED_PATH, JSON.stringify({ token: "t", issuer: ISSUER, email: "", expiresAt: "" }));
    const fetchImpl = (async () => {
      throw new Error("offline");
    }) as unknown as typeof fetch;

    expect(await logout([], { fs, fetchImpl, env: ENV })).toBe(0);
    expect(await readCredentials(fs, ENV, PIPE)).toBeNull();
  });

  test("says so when there was nothing to forget", async () => {
    const fs = new FakeFs();
    expect(await logout([], { fs, fetchImpl: fakeFetch({}).impl, env: ENV })).toBe(0);
  });
});
