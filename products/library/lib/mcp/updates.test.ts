import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Settings, Updates over MCP (lib/mcp/updates.ts): `apply_update` and `describe_updates` go through the code
 * `/api/settings/updates` runs (lib/updater.ts), managers only, and `apply_update` needs confirm repeating its tag.
 * The updater and the database are stubbed: what is checked is who may, what reaches the shared code, and what is said.
 */

const mocks = vi.hoisted(() => ({
  applyLibraryUpdate: vi.fn(),
  libraryUpdatesStatus: vi.fn(),
  serverSetupUrl: vi.fn((): string | null => null),
}));

vi.mock("@/lib/updater", () => ({ applyLibraryUpdate: mocks.applyLibraryUpdate, libraryUpdatesStatus: mocks.libraryUpdatesStatus, UPDATER: { appId: "library-updater" } }));
vi.mock("@/lib/settings/workspace", () => ({ serverSetupUrl: mocks.serverSetupUrl }));
vi.mock("@/lib/auth/provision", () => ({ ensurePersonalSpace: vi.fn(async () => "spc_mine") }));
vi.mock("@/lib/db/client", () => {
  // Every query chain resolves to the rows it is made with: a receipt written, a person's address read.
  const chain = (rows: unknown[]): unknown => {
    const c: unknown = new Proxy(() => {}, { get: (_t, p) => (p === "then" ? (res: (v: unknown) => unknown) => Promise.resolve(rows).then(res) : () => c) });
    return c;
  };
  return { getDb: () => ({ insert: () => chain([{ key: "k" }]), select: () => chain([{ email: "ada@example.test" }]), delete: () => chain([]) }) };
});

import type { McpCtx } from "./auth";
import { applyUpdateTool, describeUpdatesTool } from "./updates";

const ctxOf = (role: "admin" | "member"): McpCtx => ({ user: { id: "usr_ada", organisationId: "org_x", role, kind: "person", name: "Ada" }, keyRef: "key_x", sessionId: "mcs_x" });
const data = (r: { structuredContent?: Record<string, unknown> }) => r.structuredContent as Record<string, unknown>;

beforeEach(() => {
  mocks.applyLibraryUpdate.mockReset();
  mocks.libraryUpdatesStatus.mockReset();
  mocks.serverSetupUrl.mockReturnValue(null);
});

describe("apply_update", () => {
  it("is destructive and takes the tag, confirm repeating it, and a key", () => {
    expect(applyUpdateTool.def.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    expect((applyUpdateTool.def.inputSchema as { required: string[] }).required.sort()).toEqual(["confirm", "idempotency_key", "tag"]);
  });

  it("refuses a member, and asks the updater nothing", async () => {
    const res = await applyUpdateTool.handler(ctxOf("member"), { tag: "v1.2.3", confirm: "v1.2.3", idempotency_key: "k1" });
    expect(res.isError).toBe(true);
    expect(data(res)).toMatchObject({ error: "forbidden" });
    expect(mocks.applyLibraryUpdate).not.toHaveBeenCalled();
  });

  it("refuses a confirm that does not repeat the tag", async () => {
    const res = await applyUpdateTool.handler(ctxOf("admin"), { tag: "v1.2.3", confirm: "v1.2.4", idempotency_key: "k2" });
    expect(data(res)).toMatchObject({ error: "invalid-argument" });
    expect(mocks.applyLibraryUpdate).not.toHaveBeenCalled();
  });

  it("asks for the tag through the screen's own code, and says where a connected Library's updates are run", async () => {
    mocks.applyLibraryUpdate.mockResolvedValue({ status: 202, body: { ok: true } });
    mocks.serverSetupUrl.mockReturnValue("https://admin.example.test/server");
    const res = await applyUpdateTool.handler(ctxOf("admin"), { tag: "v1.2.3", confirm: "v1.2.3", idempotency_key: "k3" });
    expect(mocks.applyLibraryUpdate).toHaveBeenCalledWith({ tag: "v1.2.3" });
    expect(data(res)).toMatchObject({ tag: "v1.2.3", requested: true, in_admin: "https://admin.example.test/products", replayed: false });
  });

  it("answers the updater's refusal in its own words", async () => {
    mocks.applyLibraryUpdate.mockResolvedValue({ status: 409, body: { error: "That version is no longer the current release; reload the page and try again." } });
    const res = await applyUpdateTool.handler(ctxOf("admin"), { tag: "v1.2.3", confirm: "v1.2.3", idempotency_key: "k4" });
    expect(res.isError).toBe(true);
    expect(data(res)).toMatchObject({ error: "refused" });
    expect(String(data(res).message)).toContain("no longer the current release");
  });
});

describe("describe_updates", () => {
  it("refuses a member, and reads the status for a manager, null in_admin on a Library running alone", async () => {
    expect(data(await describeUpdatesTool.handler(ctxOf("member"), {}))).toMatchObject({ error: "forbidden" });
    mocks.libraryUpdatesStatus.mockResolvedValue({ check: { state: "available", latest: "v1.2.3" }, updater: { configured: true, journal: null } });
    const res = await describeUpdatesTool.handler(ctxOf("admin"), {});
    expect(data(res)).toMatchObject({ updates: { check: { state: "available", latest: "v1.2.3" } }, in_admin: null });
  });
});
