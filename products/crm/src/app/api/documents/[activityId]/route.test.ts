import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A signed PDF on a box that cannot fetch it.
 *
 * Opening the file takes the pair secret AND the origin pin
 * (`features.corsacFiles`). The secret alone lets signatures in, so on a box
 * with no CORSAC_ORIGIN and no CODEFOX_APEX the "Signed —" activity exists and
 * the deal page linked it, and every click answered 502: Corsac apparently
 * down, on a feature nobody had finished setting up.
 */

const pdf = new TextEncoder().encode("%PDF-1.7 the signed SOW");
const ref = {
  orgId: "org_acme",
  app: "corsac" as const,
  objectId: "art_9f2c",
  // An em dash, as in every title Fennec gives its own paper: a header value
  // beyond Latin-1 threw, and every signed NDA and SOW answered 500.
  filename: "SOW — Meridian (signed).pdf",
  contentType: "application/pdf",
  bytes: pdf.byteLength,
  sha256: createHash("sha256").update(pdf).digest("hex"),
  href: "https://sign.acme.test/api/files/art_9f2c",
};

let reads = 0;
let payload: Record<string, unknown> = { source: "corsac", sealed: ref };
vi.mock("@/db/client", () => ({
  db: {
    select: () => {
      reads += 1;
      const row = { payload, title: "Signed — SOW" };
      return { from: () => ({ where: () => ({ limit: async () => [row] }) }) };
    },
  },
}));

// The real `requireUser`, over a session and an access-feed answer each case
// sets — the guard is what is under test, so it is not mocked away.
const REP = { id: "usr_rep", email: "rep@acme.test", role: "member" };
const ALLOWED = { allow: true, wouldDeny: false, reason: null };
const state = vi.hoisted(() => ({ user: null as unknown, access: null as unknown }));

class RedirectError extends Error {
  constructor(public readonly to: string) {
    super(`redirect:${to}`);
  }
}

vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => ({ value: "session-token" }) }),
  // What `proxy.ts` sets: the path this request was for.
  headers: async () => ({
    get: (name: string) => (name === "x-codefox-request-path" ? "/api/documents/act_1" : null),
  }),
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new RedirectError(to);
  },
}));
vi.mock("@/modules/auth/service", () => ({ logout: async () => {}, validateSession: async () => state.user }));
vi.mock("@/modules/access/feed", () => ({ decideAccess: async () => state.access }));

const VARS = ["CORSAC_WEBHOOK_SECRET", "CORSAC_ORIGIN", "CODEFOX_APEX"] as const;
let fetched: string[];

// The first import of the route is the slow part (seconds, cold), past a test's 5 s
// under a loaded full suite; pay it once here.
beforeAll(() => import("./route"), 60_000);

async function open(vars: Partial<Record<(typeof VARS)[number], string>>) {
  Object.assign(process.env, vars);
  vi.resetModules(); // env() caches
  const { GET } = await import("./route");
  return GET(new Request("http://localhost/api/documents/act_1"), {
    params: Promise.resolve({ activityId: "act_1" }),
  });
}

describe("GET /api/documents/[activityId]", () => {
  beforeEach(() => {
    process.env.DATABASE_URL = "postgres://test:test@localhost:5432/test";
    process.env.APP_SECRET = "test-secret-0123456789abcdef0123456789abcdef";
    // Each case sets exactly what it names, whatever the shell exported.
    for (const key of VARS) delete process.env[key];
    state.user = REP;
    state.access = ALLOWED;
    reads = 0;
    fetched = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      fetched.push(String(input));
      return new Response(pdf, { status: 200, headers: { "content-type": "application/pdf" } });
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    for (const key of VARS) delete process.env[key];
  });

  it("answers 404, not 502, when the secret has no pin beside it", async () => {
    const res = await open({ CORSAC_WEBHOOK_SECRET: "s".repeat(32) });
    expect(res.status).toBe(404);
    // Decided before anything is read or asked for.
    expect(reads).toBe(0);
    expect(fetched).toEqual([]);
  });

  it("opens the PDF once the pin is there, filled in from the apex as sign.<apex>", async () => {
    const res = await open({ CORSAC_WEBHOOK_SECRET: "s".repeat(32), CODEFOX_APEX: "acme.test" });
    expect(res.status).toBe(200);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(pdf);
    expect(fetched).toEqual([ref.href]);
    expect(res.headers.get("content-disposition")).toBe(
      `inline; filename="SOW _ Meridian (signed).pdf"; filename*=UTF-8''SOW%20%E2%80%94%20Meridian%20%28signed%29.pdf`,
    );
  });

  // A fresh install wires the secret and the pin, and leaves SUITE_FILE_READERS to the operator, so Corsac refuses.
  it("sends a click Corsac refuses to the document in Corsac, not a 502", async () => {
    payload = { source: "corsac", sealed: ref, corsacDocumentId: "doc_abc123" };
    vi.stubGlobal("fetch", async () => new Response(null, { status: 403 }));
    const res = await open({ CORSAC_WEBHOOK_SECRET: "s".repeat(32), CORSAC_ORIGIN: "https://sign.acme.test" });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("https://sign.acme.test/documents/doc_abc123");
  });

  // A session alone used to open the file: someone the access feed refuses
  // (revoked in the console, ACCESS_ENFORCEMENT=enforce) kept every signed
  // contract they could name by URL, while every page turned them away.
  it("turns away a signed-in user the access feed refuses, before reading or fetching anything", async () => {
    state.access = { allow: false, wouldDeny: true, reason: "grant_revoked" };
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const res = open({ CORSAC_WEBHOOK_SECRET: "s".repeat(32), CODEFOX_APEX: "acme.test" });
    await expect(res).rejects.toMatchObject({ to: "/login?error=access_revoked" });
    expect(reads).toBe(0);
    expect(fetched).toEqual([]);
  });

  // The link opens in a new tab, so a signed-out click lands on sign-in and
  // comes back to the file, as the other file routes do — not on a bare 401.
  it("sends a signed-out click to sign in, and back to the file", async () => {
    state.user = null;
    const res = open({ CORSAC_WEBHOOK_SECRET: "s".repeat(32), CODEFOX_APEX: "acme.test" });
    await expect(res).rejects.toMatchObject({ to: "/login?next=%2Fapi%2Fdocuments%2Fact_1" });
    expect(reads).toBe(0);
    expect(fetched).toEqual([]);
  });

  // The page half: the deal draws this link only when the route would serve
  // it. A source check, in the house style for pages: the page is a server
  // component over a dozen services, and what matters is one condition.
  it("is the condition the deal page draws its link on", () => {
    const page = readFileSync(path.join(process.cwd(), "src/app/(crm)/deals/[id]/page.tsx"), "utf8");
    const link = page.slice(page.indexOf("const signedHref"), page.indexOf("`/api/documents/"));
    expect(link).toContain("features.corsacFiles()");
  });
});
