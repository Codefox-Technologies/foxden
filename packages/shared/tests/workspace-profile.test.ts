import { describe, expect, it, vi } from "vitest";
import {
  WORKSPACE_PROFILE_PATH,
  buildWorkspaceProfile,
  createWorkspaceProfileRuntime,
  overCompanyBrand,
  parseWorkspaceBrand,
  parseWorkspaceProfile,
  productWorkspaceProfile,
  profileFrom,
  type WorkspaceBrand,
} from "../src/contracts/workspace-profile.ts";
import { feedSigningPayload, TIMESTAMP_HEADER } from "../src/contracts/feed-client.ts";
import { SIGNATURE_HEADER, verifySignature } from "../src/contracts/hmac.ts";

const SECRET = "s".repeat(32);
const ORIGIN = "https://admin.example.test";
const PROFILE = { v: 1, name: "Northstar Studio", domain: "northstar.example", brand: null };
const BRAND: WorkspaceBrand = { accent: "#1f6feb", paper: "A4", supportEmail: "help@northstar.example", logoUrl: `https://admin.example.test/api/brand/logo?v=0123456789abcdef` };
const quiet = { warn: vi.fn() };

function harness(answers: Array<() => Response | Promise<Response>>, at = { ms: 1_800_000_000_000 }) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const next = answers.shift();
    if (!next) throw new Error("no answer queued");
    return next();
  }) as unknown as typeof fetch;
  const runtime = createWorkspaceProfileRuntime({
    app: "corsac",
    config: () => ({ origin: `${ORIGIN}/`, secret: SECRET }),
    fetchImpl,
    logger: quiet,
    now: () => at.ms,
  });
  return { runtime, calls, at };
}

const ok = (body: unknown) => () => Response.json(body);

describe("parseWorkspaceProfile", () => {
  it("reads a profile and normalises it", () => {
    expect(parseWorkspaceProfile({ v: 1, name: "  Northstar \n Studio ", domain: " Northstar.Example " })).toEqual(PROFILE);
  });

  it("is null for anything that is not a profile", () => {
    for (const value of [null, undefined, "x", 3, [], {}, { v: 2, name: "A" }, { v: 1 }, { v: 1, name: 7 }, { v: 1, name: "   " }]) {
      expect(parseWorkspaceProfile(value)).toBeNull();
    }
  });

  it("drops control characters from a name (attack: a line break written into an email subject)", () => {
    expect(parseWorkspaceProfile({ v: 1, name: "Acme\r\nBcc: someone@example.test\u0000" })?.name).toBe("Acme Bcc: someone@example.test");
  });

  it("drops a domain that is not a hostname (attack: markup in a field a product draws)", () => {
    for (const domain of ["<script>", "a b.example", "example", "https://a.example", "a.example/path", 7, null, ""]) {
      expect(parseWorkspaceProfile({ v: 1, name: "A", domain })).toEqual({ v: 1, name: "A", domain: null, brand: null });
    }
  });
});

describe("the company's brand", () => {
  it("drops an accent that is not a colour (attack: CSS written into a stylesheet or an email's inline style)", () => {
    for (const accent of ["red", "#12345", "#1234567", "#12345g", "#fff; background:url(https://evil.example/x)", "expression(alert(1))", 7]) {
      expect(parseWorkspaceBrand({ ...BRAND, accent })?.accent ?? null).toBeNull();
    }
  });

  it("drops a logo address that is not a plain http(s) one (attack: javascript: or data: in an img, credentials in a URL)", () => {
    for (const logoUrl of ["javascript:alert(1)", "data:image/svg+xml,<svg onload=alert(1)>", "/api/brand/logo", "https://user:pass@admin.example.test/logo", "x".repeat(600), 3]) {
      expect(parseWorkspaceBrand({ ...BRAND, logoUrl })?.logoUrl ?? null).toBeNull();
    }
  });

  it("keeps the logo only when the connected Admin serves it (attack: a tracking image on somebody else's server)", () => {
    const profile = parseWorkspaceProfile({ ...PROFILE, brand: BRAND })!;
    expect(profileFrom("https://admin.example.test/", profile).brand).toEqual(BRAND);
    expect(profileFrom("https://admin.example.test", { ...profile, brand: { ...BRAND, logoUrl: "https://evil.example/logo.png" } }).brand).toEqual({ ...BRAND, logoUrl: null });
    // A brand that was only that logo is no brand at all.
    expect(profileFrom("https://admin.example.test", { ...profile, brand: { accent: null, paper: null, supportEmail: null, logoUrl: "https://evil.example/l.png" } }).brand).toBeNull();
  });

  it("the runtime applies that rule to what it keeps", async () => {
    const { runtime } = harness([ok({ ...PROFILE, brand: { ...BRAND, logoUrl: "https://evil.example/logo.png" } })]);
    expect((await runtime.current())?.brand).toEqual({ ...BRAND, logoUrl: null });
  });

  it("overCompanyBrand: the product's own value where set, else the company's", () => {
    expect(overCompanyBrand({ accent: "#000000", logoUrl: null, supportEmail: "  " }, BRAND as WorkspaceBrand)).toEqual({ accent: "#000000", logoUrl: BRAND.logoUrl, supportEmail: BRAND.supportEmail });
    expect(overCompanyBrand({ accent: null, logoUrl: "/own/logo" }, null)).toEqual({ accent: null, logoUrl: "/own/logo" });
  });
});

describe("buildWorkspaceProfile", () => {
  it("answers what Admin holds, and nothing for a company with no name", () => {
    expect(buildWorkspaceProfile({ name: "Northstar Studio", domain: "northstar.example" })).toEqual(PROFILE);
    expect(buildWorkspaceProfile({ name: "Northstar Studio" })).toEqual({ ...PROFILE, domain: null });
    expect(buildWorkspaceProfile({ name: " " })).toBeNull();
  });
});

describe("the workspace profile runtime", () => {
  it("makes no request and answers null when Admin is not connected", async () => {
    const fetchImpl = vi.fn();
    const runtime = createWorkspaceProfileRuntime({ app: "corsac", config: () => null, fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(runtime.configured()).toBe(false);
    expect(await runtime.current()).toBeNull();
    await runtime.refreshNow();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("signs the request the way the access feed does, for its own app", async () => {
    const { runtime, calls, at } = harness([ok(PROFILE)]);
    expect(await runtime.current()).toEqual(PROFILE);
    const path = `${WORKSPACE_PROFILE_PATH}?app=corsac`;
    expect(calls[0]!.url).toBe(`${ORIGIN}${path}`);
    const headers = calls[0]!.init.headers as Record<string, string>;
    const timestamp = String(Math.floor(at.ms / 1000));
    expect(headers[TIMESTAMP_HEADER]).toBe(timestamp);
    expect(verifySignature(feedSigningPayload(timestamp, path), SECRET, headers[SIGNATURE_HEADER]!)).toBe(true);
    expect(calls[0]!.init.cache).toBe("no-store");
    expect(calls[0]!.init.redirect).toBe("manual");
  });

  it("answers a stale cache at once and refreshes behind the caller", async () => {
    let release!: (response: Response) => void;
    const slow = () => new Promise<Response>((resolve) => { release = resolve; });
    const { runtime, calls, at } = harness([ok(PROFILE), slow]);
    await runtime.current();
    at.ms += 61_000;
    // Admin has not answered yet, and the caller is not kept waiting for it.
    expect(await runtime.current()).toEqual(PROFILE);
    expect(calls).toHaveLength(2);
    release(Response.json({ ...PROFILE, name: "Northstar Group" }));
    await runtime.refreshNow().catch(() => {});
  });

  it("keeps the last good answer when Admin is down, and does not ask again until the next interval", async () => {
    const down = () => { throw new Error("connect ECONNREFUSED"); };
    const { runtime, calls, at } = harness([ok(PROFILE), down, ok({ ...PROFILE, name: "Northstar Group" })]);
    await runtime.current();
    at.ms += 61_000;
    expect(await runtime.current()).toEqual(PROFILE);
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    at.ms += 30_000;
    expect(await runtime.current()).toEqual(PROFILE);
    expect(calls).toHaveLength(2);
    at.ms += 31_000;
    await runtime.current();
    await vi.waitFor(async () => expect((await runtime.current())?.name).toBe("Northstar Group"));
  });

  it("a cold cache waits once, then a dead Admin costs later readers nothing", async () => {
    const down = () => { throw new Error("timeout"); };
    const { runtime, calls } = harness([down]);
    expect(await runtime.current()).toBeNull();
    expect(await runtime.current()).toBeNull();
    expect(calls).toHaveLength(1);
  });

  it("is single-flight: readers arriving together share one request", async () => {
    const { runtime, calls } = harness([ok(PROFILE)]);
    const all = await Promise.all([runtime.current(), runtime.current(), runtime.current()]);
    expect(all).toEqual([PROFILE, PROFILE, PROFILE]);
    expect(calls).toHaveLength(1);
  });

  it("never throws and never takes a refusal or a malformed body for a profile", async () => {
    const { runtime } = harness([
      () => new Response("nope", { status: 401 }),
      () => new Response("<html>", { status: 200 }),
      ok({ v: 9, name: "Other" }),
      () => new Response(null, { status: 302, headers: { location: "https://elsewhere.example.test/" } }),
    ]);
    for (let i = 0; i < 4; i++) {
      await runtime.refreshNow();
      expect(await runtime.current()).toBeNull();
    }
  });

  it("peek never waits: nothing on a cold cache, the answer once it lands, and a refresh behind a stale one", async () => {
    const { runtime, calls, at } = harness([ok(PROFILE), ok({ ...PROFILE, name: "Northstar Group" })]);
    expect(runtime.peek()).toBeNull();
    expect(calls).toHaveLength(1);
    // A second reader inside the interval starts nothing.
    expect(runtime.peek()).toBeNull();
    expect(calls).toHaveLength(1);
    await vi.waitFor(() => expect(runtime.peek()).toEqual(PROFILE));
    at.ms += 61_000;
    expect(runtime.peek()).toEqual(PROFILE);
    expect(calls).toHaveLength(2);
    await vi.waitFor(() => expect(runtime.peek()?.name).toBe("Northstar Group"));
  });

  it("peek survives an Admin that is down (attack on availability: an outage must not reach a product's page)", async () => {
    const down = () => { throw new Error("connect ECONNREFUSED"); };
    const { runtime, calls } = harness([down]);
    expect(runtime.peek()).toBeNull();
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    expect(runtime.peek()).toBeNull();
    expect(calls).toHaveLength(1);
  });
});

describe("productWorkspaceProfile", () => {
  it("needs both halves of the connection to Admin", async () => {
    const fetchImpl = vi.fn(async () => Response.json(PROFILE)) as unknown as typeof fetch;
    for (const env of [{}, { CODEFOX_AUTH_ORIGIN: ORIGIN }, { CODEFOX_AUTH_FEED_SECRET: SECRET }]) {
      const reader = productWorkspaceProfile("pampas", () => env, { fetchImpl, globalKey: undefined });
      expect(reader.workspaceSetInAdmin()).toBe(false);
      expect(reader.workspaceAdminUrl()).toBeNull();
      expect(reader.serverSetupUrl()).toBeNull();
      expect(await reader.workspaceProfile()).toBeNull();
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
