import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SIGNATURE_HEADER, signBody } from "@codefox/shared/contracts/hmac.ts";
import { TIMESTAMP_HEADER } from "@codefox/shared/contracts/feed-client.ts";
import { resetEnvCacheForTests } from "@/config/env";
import { ROLE_SCOPE, readAppMirror, roleScope } from "./service";

/**
 * The failure this file exists for: Arctic's session middleware caught
 * `/api/admin/mirror`, answered 302 → its sign-in page, and the console —
 * following the redirect and calling `.json()` on HTML — showed the operator
 * `Unexpected token '<'` under a red "unreachable" badge. The product was
 * healthy; the message named neither the cause nor the fix.
 */

const ENV = {
  DATABASE_URL: "postgres://auth:auth@localhost:5432/codefox_auth",
  APP_SECRET: "0123456789abcdef0123456789abcdef",
  HOME_ORG_ID: "org_codefox",
  RECALL_ORIGIN: "https://meet.codefox.ai",
  FEED_SECRET_RECALL: "0123456789abcdef0123456789abcdef",
  CORSAC_ORIGIN: "https://sign.codefox.ai",
  FEED_SECRET_CORSAC: "0123456789abcdef0123456789abcdef",
  COMMUNICATIONS_ORIGIN: "https://agent.codefox.ai",
  FEED_SECRET_COMMUNICATIONS: "0123456789abcdef0123456789abcdef",
  FENNEC_ORIGIN: "https://crm.codefox.ai",
  FEED_SECRET_FENNEC: "0123456789abcdef0123456789abcdef",
};

const KEYS = Object.keys(ENV);
let saved: Record<string, string | undefined> = {};

beforeEach(() => {
  saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(ENV)) process.env[k] = v;
  resetEnvCacheForTests();
});

afterEach(() => {
  for (const key of KEYS) {
    const value = saved[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  resetEnvCacheForTests();
  vi.unstubAllGlobals();
});

/** Returns the init the probe was called with, so the test can assert on it. */
function stubFetch(response: Response): { init: RequestInit | undefined } {
  const seen: { init: RequestInit | undefined } = { init: undefined };
  vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) => {
    seen.init = init;
    return response;
  });
  return seen;
}

describe("readAppMirror", () => {
  it("never follows a redirect, and names the middleware as the cause", async () => {
    const seen = stubFetch(
      new Response(null, { status: 302, headers: { location: "/signin" } }),
    );

    const mirror = await readAppMirror("recall");

    expect(seen.init?.redirect).toBe("manual");
    expect(mirror.status).toBe("unreachable");
    expect(mirror.detail).toContain("/signin");
    expect(mirror.detail).toContain("session middleware");
  });

  it("blames a stale origin, not the middleware, when the redirect crosses hosts", async () => {
    // The outage: RECALL_ORIGIN still named recall.codefox.ai, whose
    // edge 301s to meet.codefox.ai. Arctic's matcher was already correct; the
    // old message pointed the operator at it anyway.
    process.env.RECALL_ORIGIN = "https://recall.codefox.ai";
    resetEnvCacheForTests();
    stubFetch(
      new Response(null, {
        status: 301,
        headers: { location: "https://meet.codefox.ai/api/admin/mirror" },
      }),
    );

    const mirror = await readAppMirror("recall");

    expect(mirror.status).toBe("unreachable");
    expect(mirror.detail).toContain("RECALL_ORIGIN");
    expect(mirror.detail).toContain("https://meet.codefox.ai");
    expect(mirror.detail).not.toContain("session middleware");
  });

  it("reports an HTML body as such rather than as a JSON parse error", async () => {
    stubFetch(
      new Response("<!DOCTYPE html><html></html>", {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      }),
    );

    const mirror = await readAppMirror("recall");

    expect(mirror.status).toBe("unreachable");
    expect(mirror.detail).toContain("text/html");
    expect(mirror.detail).not.toContain("Unexpected token");
  });

  it("reads a healthy product", async () => {
    stubFetch(
      Response.json({
        users: 6,
        feedCursor: "00000000000000000042",
        enforcement: "enforce",
        roles: { usr_1: "admin", usr_2: "member" },
      }),
    );

    const mirror = await readAppMirror("recall");

    expect(mirror.status).toBe("ok");
    expect(mirror.users).toBe(6);
    expect(mirror.enforcement).toBe("enforce");
    expect(mirror.roles).toEqual({ usr_1: "admin", usr_2: "member" });
    expect(mirror.library).toBeNull(); // says nothing: files on its own disk, or a product from before
  });

  it("reads whether the product reaches Library, and nothing it does not recognise", async () => {
    stubFetch(Response.json({ users: 1, library: "unreachable" }));
    expect((await readAppMirror("recall")).library).toBe("unreachable");
    stubFetch(Response.json({ users: 1, library: "down" }));
    expect((await readAppMirror("recall")).library).toBeNull();
  });

  it("reports roles as unknown, never as an empty roster, when a product omits or garbles them", async () => {
    // A product deployed before the `roles` field, or one answering with the
    // wrong shape, must read as "no answer" — an empty object here would render
    // in the drawer as "the product has no opinion about anyone", which is a
    // different and false claim.
    stubFetch(
      Response.json({
        users: 6,
        feedCursor: "00000000000000000042",
        enforcement: "enforce",
        roles: ["admin"],
      }),
    );

    expect((await readAppMirror("recall")).roles).toBeNull();

    stubFetch(
      Response.json({ users: 6, feedCursor: "00000000000000000042", enforcement: "enforce" }),
    );

    expect((await readAppMirror("recall")).roles).toBeNull();
  });

  it("drops non-string role values rather than rejecting the whole map", async () => {
    stubFetch(
      Response.json({
        users: 2,
        feedCursor: "00000000000000000042",
        enforcement: "enforce",
        roles: { usr_1: "admin", usr_2: 7 },
      }),
    );

    expect((await readAppMirror("recall")).roles).toEqual({ usr_1: "admin" });
  });

  it("reads who manages a product's people, and says so in the role sentence", async () => {
    stubFetch(Response.json({ users: 4, feedCursor: "1", enforcement: "enforce", peopleManagedBy: "admin" }));
    expect((await readAppMirror("fennec")).peopleManagedBy).toBe("admin");
    stubFetch(Response.json({ users: 4, feedCursor: "1", enforcement: "enforce", peopleManagedBy: "admin" }));
    expect(await roleScope("fennec")).toEqual({
      follows: true,
      text: "Fennec follows this role: a change here applies within a few minutes, or at once when they next sign in.",
    });

    stubFetch(Response.json({ users: 4, feedCursor: "1", enforcement: "enforce", peopleManagedBy: "fennec" }));
    expect(await roleScope("fennec")).toEqual({ follows: false, text: ROLE_SCOPE });
  });

  it("reads an older product without the field, or one it cannot reach, as only seeding the role", async () => {
    // Overstating is the failure that matters: telling an operator a change
    // applies when it does not is how somebody believes they promoted a person.
    stubFetch(Response.json({ users: 4, feedCursor: "1", enforcement: "enforce" }));
    expect((await readAppMirror("fennec")).peopleManagedBy).toBeNull();
    stubFetch(Response.json({ users: 4, feedCursor: "1", enforcement: "enforce" }));
    expect(await roleScope("fennec")).toEqual({ follows: false, text: ROLE_SCOPE });

    stubFetch(new Response("down", { status: 503 }));
    expect(await roleScope("fennec")).toEqual({ follows: false, text: ROLE_SCOPE });

    // No product side at all: never probed.
    expect(await roleScope("management")).toEqual({ follows: false, text: ROLE_SCOPE });
  });
});

/**
 * Issue #1009: the derived feed secret. An apex names every product's origin,
 * so the probe must go out only to products `CODEFOX_SUITE` lists — never to a
 * box the apex merely named.
 */
describe("readAppMirror with a derived secret", () => {
  const EXTRA = ["CODEFOX_APEX", "CODEFOX_SUITE", "CODEFOX_BOX_KEY", "FENNEC_ORIGIN", "FEED_SECRET_FENNEC"];
  let extraSaved: Record<string, string | undefined> = {};

  beforeEach(() => {
    extraSaved = Object.fromEntries(EXTRA.map((k) => [k, process.env[k]]));
    for (const k of EXTRA) delete process.env[k];
    process.env.CODEFOX_APEX = "acme.io";
    process.env.CODEFOX_BOX_KEY = "a".repeat(64);
    resetEnvCacheForTests();
  });

  afterEach(() => {
    for (const k of EXTRA) {
      if (extraSaved[k] === undefined) delete process.env[k];
      else process.env[k] = extraSaved[k];
    }
    resetEnvCacheForTests();
  });

  it("does not probe a product the apex named but CODEFOX_SUITE does not list", async () => {
    process.env.CODEFOX_SUITE = "management,corsac";
    resetEnvCacheForTests();
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    const mirror = await readAppMirror("fennec");

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(mirror.origin).toBe("https://crm.acme.io");
    expect(mirror.status).toBe("not_configured");
  });

  it("probes a suite member, signing with the box-key-derived secret", async () => {
    process.env.CODEFOX_SUITE = "management,fennec";
    resetEnvCacheForTests();
    const seen = stubFetch(Response.json({ users: 1 }));

    const mirror = await readAppMirror("fennec");

    expect(mirror.status).toBe("ok");
    const headers = seen.init?.headers as Record<string, string>;
    const timestamp = headers[TIMESTAMP_HEADER]!;
    expect(headers[SIGNATURE_HEADER]).toBe(
      signBody(`${timestamp}./api/admin/mirror`, "OVc9p-Ugr7HqHrEUrq-Xr9-NJLyaHjVzl8OSFm_lJa0"),
    );
  });
});
