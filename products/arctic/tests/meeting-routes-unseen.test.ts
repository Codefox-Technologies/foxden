import { readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it, vi } from "vitest";

/**
 * Every route under /api/meetings/[id], every method, for a member who cannot
 * see the meeting (someone else's, private): one answer, 404 "Not found",
 * the same as for an id that does not exist, so no route confirms that a
 * meeting is there. The meeting screen reads that 404 as its not-found notice
 * (`isNotFound`, lib/api.ts). Discovered from disk, so a new route is held to
 * it without anyone remembering to add it here.
 */

const mocks = vi.hoisted(() => ({ getSessionCtx: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth", () => ({ getSessionCtx: mocks.getSessionCtx, auth: async () => null }));

// The private features too, so their own visibility check is what answers,
// not the distribution switch in front of it.
const savedEnv = {
  ARCTIC_SIDECAR_ENABLED: process.env.ARCTIC_SIDECAR_ENABLED,
  ARCTIC_AGENT_ASSIST_ENABLED: process.env.ARCTIC_AGENT_ASSIST_ENABLED,
  ARCTIC_BRAND_MOMENT_ENABLED: process.env.ARCTIC_BRAND_MOMENT_ENABLED,
};
process.env.ARCTIC_SIDECAR_ENABLED = "1";
process.env.ARCTIC_AGENT_ASSIST_ENABLED = "1";
process.env.ARCTIC_BRAND_MOMENT_ENABLED = "1";

const { createTestDatabase } = await import("./pg");
const testDb = await createTestDatabase();
const { applySchema, getDb, upsertMeeting } = await import("@/lib/db");
await applySchema();

const ORG = "org_acme_test";
const ID = "m_private00001";
const member = { userId: "u_member", orgId: ORG, role: "member" as const, email: "member@acme.test" };
const managerOfOrg = { ...member, userId: "u_boss", role: "admin" as const, email: "boss@acme.test" };

const db = getDb()!;
await db`insert into organizations (id, domain, name) values (${ORG}, 'acme.test', 'Acme')`;
await db`insert into users (id, email, org_id, role) values
  ('u_owner', 'owner@acme.test', ${ORG}, 'member'),
  ('u_member', 'member@acme.test', ${ORG}, 'member'),
  ('u_boss', 'boss@acme.test', ${ORG}, 'admin')`;
await upsertMeeting({
  id: ID,
  orgId: ORG,
  createdBy: "u_owner",
  visibility: "private",
  title: "Owner's private call",
  status: "done",
  platform: "google_meet",
  startedAt: "2026-11-16T10:00:00.000Z",
  createdAt: "2026-11-16T10:00:00.000Z",
  transcript: [{ id: "s1", t: 0, speaker: "A", text: "x".repeat(300) }],
  notes: "",
  invitedAttendees: [],
  recordings: [],
} as never);

afterAll(async () => {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  await testDb.drop();
});

/** Disabled for everyone, whoever asks and whatever they ask about: not a visibility answer. */
const ALWAYS_REFUSED = new Set(["email/route.ts"]);
const METHODS = ["GET", "POST", "PATCH", "PUT", "DELETE"] as const;

const root = fileURLToPath(new URL("../app/api/meetings/[id]", import.meta.url));
function routeFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return routeFiles(path);
    return name === "route.ts" ? [path] : [];
  });
}
const files = routeFiles(root).map((f) => relative(root, f)).filter((f) => !ALWAYS_REFUSED.has(f));

async function call(file: string, method: (typeof METHODS)[number], handler: Function) {
  const sub = file.replace(/\/?route\.ts$/, "");
  const url = `http://app.test/api/meetings/${ID}${sub ? `/${sub}` : ""}`;
  const req = new Request(url, {
    method,
    ...(method === "GET" || method === "DELETE"
      ? {}
      : { headers: { "content-type": "application/json" }, body: JSON.stringify({ question: "what?", visibility: "org" }) }),
  });
  return (await handler(req, { params: Promise.resolve({ id: ID }) })) as Response;
}

describe("every meeting route, for a meeting the caller cannot see", () => {
  it("finds the routes", () => {
    expect(files).toContain("route.ts");
    expect(files.length).toBeGreaterThan(10);
  });

  for (const viewer of [member, managerOfOrg]) {
    for (const file of files) {
      it(`${file} answers 404 to a ${viewer.role}`, async () => {
        mocks.getSessionCtx.mockResolvedValue(viewer);
        const mod = (await import(/* @vite-ignore */ join(root, file))) as Record<string, unknown>;
        const handlers = METHODS.filter((m) => typeof mod[m] === "function");
        expect(handlers.length).toBeGreaterThan(0);
        for (const method of handlers) {
          const res = await call(file, method, mod[method] as Function);
          expect({ method, status: res.status }).toEqual({ method, status: 404 });
        }
      });
    }
  }

  it("leaves the meeting exactly as it was", async () => {
    const [row] = await db<{ visibility: string }[]>`select visibility from meetings where id = ${ID}`;
    expect(row.visibility).toBe("private");
  });
});
