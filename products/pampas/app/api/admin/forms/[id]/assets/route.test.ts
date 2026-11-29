import { beforeEach, describe, expect, it, vi } from "vitest";

/** The builder's image upload at its HTTP boundary: who may send, what is refused, and the URL it answers. */
const mocks = vi.hoisted(() => ({
  requireApiUser: vi.fn(),
  isSameOrigin: vi.fn(),
  storeAsset: vi.fn(),
  recordAsset: vi.fn(),
  form: { value: [{ id: "frm_1" }] as Array<{ id: string }> },
}));

vi.mock("@/lib/auth/require-api-user", () => ({ requireApiUser: mocks.requireApiUser }));
vi.mock("@/lib/auth/request-guard", () => ({ isSameOrigin: mocks.isSameOrigin }));
vi.mock("@/lib/forms/assets", () => ({ MAX_ASSET_BYTES: 5 * 1024 * 1024, storeAsset: mocks.storeAsset, recordAsset: mocks.recordAsset }));
vi.mock("@/lib/db/client", () => ({
  db: { select: () => ({ from: () => ({ where: () => ({ limit: async () => mocks.form.value }) }) }) },
}));

const { POST } = await import("./route");

function upload(file: Blob | string | null = new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" })) {
  const body = new FormData();
  if (file !== null) body.set("file", file);
  return POST(new Request("http://pampas.test/api/admin/forms/frm_1/assets", { method: "POST", body }), {
    params: Promise.resolve({ id: "frm_1" }),
  });
}

beforeEach(() => {
  mocks.requireApiUser.mockReset().mockResolvedValue({ id: "usr_1", role: "admin" });
  mocks.isSameOrigin.mockReset().mockReturnValue(true);
  mocks.storeAsset.mockReset().mockResolvedValue({ ok: true, path: "/api/public/assets/frm_1/abc.png" });
  mocks.form.value = [{ id: "frm_1" }];
});

describe("POST /api/admin/forms/:id/assets", () => {
  it("answers the same-origin path, so an http install's builder keeps it", async () => {
    const res = await upload();
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ url: "/api/public/assets/frm_1/abc.png" });
    expect(mocks.storeAsset).toHaveBeenCalledWith("frm_1", new Uint8Array([1, 2, 3]));
  });

  it("refuses a cross-site post before reading the session", async () => {
    mocks.isSameOrigin.mockReturnValue(false);
    expect((await upload()).status).toBe(403);
    expect(mocks.requireApiUser).not.toHaveBeenCalled();
  });

  it("passes the 401 through when nobody is signed in", async () => {
    mocks.requireApiUser.mockResolvedValue(Response.json({ code: "unauthorized" }, { status: 401 }));
    expect((await upload()).status).toBe(401);
  });

  it("takes a member's upload: members edit forms in the builder too", async () => {
    mocks.requireApiUser.mockResolvedValue({ id: "usr_2", role: "member" });
    expect((await upload()).status).toBe(201);
    expect(mocks.storeAsset).toHaveBeenCalled();
  });

  it("refuses a body with no file", async () => {
    expect((await upload(null)).status).toBe(400);
    expect((await upload("text")).status).toBe(400);
  });

  it("refuses a file over 5 MB before storing it", async () => {
    const res = await upload(new Blob([new Uint8Array(5 * 1024 * 1024 + 1)]));
    expect(res.status).toBe(413);
    expect(mocks.storeAsset).not.toHaveBeenCalled();
  });

  it("404s an unknown form", async () => {
    mocks.form.value = [];
    expect((await upload()).status).toBe(404);
  });

  it.each([
    ["asset_type_unsupported", 415],
    ["asset_too_large", 413],
    ["asset_unreadable", 422],
  ])("answers %s as %i", async (code, status) => {
    mocks.storeAsset.mockResolvedValue({ ok: false, code });
    const res = await upload();
    expect(res.status).toBe(status);
    expect(await res.json()).toEqual({ code });
  });
});
