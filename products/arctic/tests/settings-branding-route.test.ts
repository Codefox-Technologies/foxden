import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The workspace-branding endpoint at its HTTP boundary.
 *
 * What is worth pinning here rather than in the resolver's own tests: who is
 * allowed to write (a member reading their org's branding is normal; a member
 * changing it is not), and that a request naming one field leaves the others
 * alone. The second is the whole reason `setOrgBranding` distinguishes an
 * absent field from an explicit null, and it is the kind of thing that breaks
 * quietly — a save of the logo that silently un-renames the workspace.
 *
 * `getDb` is stubbed to null so `lib/org-brand.ts` uses its process-Map
 * fallback: the same code path a zero-setup install runs on, and no temp file.
 */

const mocks = vi.hoisted(() => ({ getSessionCtx: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth", () => ({ getSessionCtx: mocks.getSessionCtx }));
vi.mock("@/lib/db", () => ({ getDb: () => null }));

const { GET, PATCH } = await import("@/app/api/settings/branding/route");

const admin = { userId: "u_1", orgId: "org_nw", role: "admin" as const, email: "boss@nw.test" };
const member = { userId: "u_2", orgId: "org_nw", role: "member" as const, email: "dev@nw.test" };

const patch = (body: unknown) =>
  PATCH(new Request("http://app.test/api/settings/branding", { method: "PATCH", body: JSON.stringify(body) }));

beforeEach(() => {
  mocks.getSessionCtx.mockReset();
});

describe("GET /api/settings/branding", () => {
  it("refuses a caller with no session", async () => {
    mocks.getSessionCtx.mockResolvedValue(null);
    expect((await GET()).status).toBe(401);
  });

  it("lets a member read, and tells the UI they may not write", async () => {
    mocks.getSessionCtx.mockResolvedValue(member);
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.canEdit).toBe(false);
    expect(body.limits.nameMax).toBeGreaterThan(0);
  });
});

describe("PATCH /api/settings/branding", () => {
  it("refuses a member", async () => {
    mocks.getSessionCtx.mockResolvedValue(member);
    const res = await patch({ productName: "Northwind" });
    expect(res.status).toBe(403);
  });

  it("refuses a request that changes nothing", async () => {
    mocks.getSessionCtx.mockResolvedValue(admin);
    expect((await patch({})).status).toBe(400);
  });

  it("refuses an invalid field without writing the valid ones", async () => {
    // Its own org: the process-Map store outlives a test, and this case is
    // about a row that must NOT exist.
    mocks.getSessionCtx.mockResolvedValue({ ...admin, orgId: "org_refused" });
    const res = await patch({ productName: "Fjord", markImage: "https://evil.test/logo.png" });
    expect(res.status).toBe(400);

    const after = await (await GET()).json();
    expect(after.custom.productName).toBe(false);
  });

  it("saves one field at a time and leaves the rest standing", async () => {
    mocks.getSessionCtx.mockResolvedValue(admin);
    // A PNG by its signature: the logo check reads the bytes, never the label.
    const png = Buffer.alloc(48, 9);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(png);
    const logo = `data:image/png;base64,${png.toString("base64")}`;

    let body = await (await patch({ productName: "Northwind" })).json();
    expect(body.productName).toBe("Northwind");

    body = await (await patch({ markImage: logo })).json();
    expect(body).toMatchObject({ productName: "Northwind", markImage: logo });

    body = await (await patch({ byline: "none" })).json();
    expect(body).toMatchObject({ productName: "Northwind", markImage: logo, bylineMode: "none" });
    expect(body.byline).toBe("");

    // Empty string is the "put it back" request, and it must not take the
    // logo with it.
    body = await (await patch({ productName: "" })).json();
    expect(body.custom.productName).toBe(false);
    expect(body.markImage).toBe(logo);
  });
});
