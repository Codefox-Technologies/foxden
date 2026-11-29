import { describe, expect, it } from "vitest";
import { answerMirror, mirrorRouteResponse, parseLibraryReach, parseMirrorBuild } from "../src/contracts/mirror.ts";
import { feedSigningPayload, TIMESTAMP_HEADER } from "../src/contracts/feed-client.ts";
import { SIGNATURE_HEADER, signBody } from "../src/contracts/hmac.ts";

const SECRET = "s".repeat(32);
const NOW = 1_800_000_000_000;
const ts = String(NOW / 1000);
const base = {
  app: "corsac" as const,
  secret: SECRET,
  cursor: () => "c42",
  enforcement: () => "enforce",
  report: async () => ({ users: 2, roles: { u1: "admin", u2: "member" }, peopleManagedBy: "admin" }),
  now: () => NOW,
};

function signed(path = "/api/admin/mirror", timestamp = ts, secret = SECRET) {
  return new Request(`https://corsac.example.test${path}`, {
    headers: { [TIMESTAMP_HEADER]: timestamp, [SIGNATURE_HEADER]: signBody(feedSigningPayload(timestamp, path), secret) },
  });
}

describe("answerMirror", () => {
  it("answers a signed request with the product's row", async () => {
    const res = await answerMirror(signed(), base);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({
      app: "corsac",
      users: 2,
      feedCursor: "c42",
      enforcement: "enforce",
      roles: { u1: "admin", u2: "member" },
      peopleManagedBy: "admin",
      process: { memoryBytes: expect.any(Number), upSeconds: expect.any(Number) },
    });
  });

  it("has no endpoint without a secret (attack: an unauthenticated roster)", async () => {
    expect((await answerMirror(signed(), { ...base, secret: undefined })).status).toBe(404);
  });

  it("refuses a missing, stale or forged signature", async () => {
    expect((await answerMirror(new Request("https://x.test/api/admin/mirror"), base)).status).toBe(401);
    expect((await answerMirror(signed(undefined, String(NOW / 1000 - 3600)), base)).status).toBe(401);
    expect((await answerMirror(signed(undefined, ts, "t".repeat(32)), base)).status).toBe(401);
  });

  it("binds the signature to the path and query (attack: a replay against another route)", async () => {
    const req = signed("/api/admin/mirror");
    const moved = new Request("https://corsac.example.test/api/admin/mirror?x=1", { headers: req.headers });
    expect((await answerMirror(moved, base)).status).toBe(401);
  });
});

describe("mirrorRouteResponse", () => {
  const roster = [
    { id: "u1", role: "admin", seesTeam: false },
    { id: "u2", role: "member", seesTeam: true },
  ];

  /** Fennec's shape: a roster with a column only its own role mapping reads. */
  const route = {
    app: "fennec" as const,
    secret: SECRET,
    cursor: () => "c42",
    enforcement: () => "enforce",
    users: async () => roster,
    roleFor: (u: (typeof roster)[number]) => (u.role === "member" && u.seesTeam ? "manager" : u.role),
    peopleManagedBy: "admin",
    env: {},
    feedSecret: SECRET,
    now: () => NOW,
  };

  it("builds the report around the roster, with the product's own role words", async () => {
    const body = await (await mirrorRouteResponse(signed(), route)).json();
    expect(body).toMatchObject({
      app: "fennec",
      users: 2,
      roles: { u1: "admin", u2: "manager" },
      peopleManagedBy: "admin",
      config: { items: expect.any(Array) },
    });
  });

  it("answers unknown rather than lost-everyone for a roster it cannot read (Arctic's fallback)", async () => {
    const body = await (await mirrorRouteResponse(signed(), { ...route, users: async () => null })).json();
    expect(body.users).toBeNull();
    expect(body.roles).toBeNull();
  });

  it("omits peopleManagedBy when the product has no word, and has no endpoint without a secret", async () => {
    const omitted = await (await mirrorRouteResponse(signed(), { ...route, peopleManagedBy: undefined })).json();
    expect(omitted).not.toHaveProperty("peopleManagedBy");
    expect((await mirrorRouteResponse(signed(), { ...route, secret: null })).status).toBe(404);
  });
  it("says when membership is Admin's while levels stay local (Arctic paired), and omits it otherwise", async () => {
    const paired = await (await mirrorRouteResponse(signed(), { ...route, peopleManagedBy: "arctic", membershipManagedBy: "admin" as const })).json();
    expect(paired).toMatchObject({ peopleManagedBy: "arctic", membershipManagedBy: "admin" });
    expect(await (await mirrorRouteResponse(signed(), route)).json()).not.toHaveProperty("membershipManagedBy");
  });
  it("says which build is running, as facts, and says nothing from an unstamped build", async () => {
    const stamped = await (await mirrorRouteResponse(signed(), { ...route, env: { ...route.env, GIT_SHA: "26A2648AF6C0FFEE", BUILD_NUMBER: "139", APP_VERSION: "0.2.0" } })).json();
    expect(stamped.build).toEqual({ release: "0.2.0.139", number: 139, sha: "26a2648af6" });
    expect(await (await mirrorRouteResponse(signed(), route)).json()).not.toHaveProperty("build");
  });
});

describe("mirror library", () => {
  it("says whether Library answers where the product keeps its files there, and nothing otherwise", async () => {
    const route = {
      app: "corsac" as const, secret: SECRET, cursor: () => null, enforcement: () => null, now: () => NOW,
      users: async () => [], env: {}, feedSecret: SECRET,
    };
    expect(await (await mirrorRouteResponse(signed(), { ...route, library: async () => "unreachable" as const })).json()).toMatchObject({ library: "unreachable" });
    expect(await (await mirrorRouteResponse(signed(), { ...route, library: async () => null })).json()).not.toHaveProperty("library");
    expect(await (await mirrorRouteResponse(signed(), route)).json()).not.toHaveProperty("library");
    expect([parseLibraryReach("reachable"), parseLibraryReach("down"), parseLibraryReach(1)]).toEqual(["reachable", null, null]);
  });
});

describe("mirror build", () => {
  it("is read defensively: a block that is not the stamp's shape is no build, never a string to print", () => {
    expect(parseMirrorBuild({ release: "0.2.0.139", number: 139, sha: "26a2648af6" })).toEqual({ release: "0.2.0.139", number: 139, sha: "26a2648af6" });
    expect(parseMirrorBuild({ release: "<script>", number: "139", sha: "not hex" })).toBeNull();
    expect(parseMirrorBuild({ release: "1.0", number: -3, sha: null })).toEqual({ release: "1.0", number: null, sha: null });
    expect(parseMirrorBuild("version 1")).toBeNull();
    expect(parseMirrorBuild(null)).toBeNull();
  });
});
