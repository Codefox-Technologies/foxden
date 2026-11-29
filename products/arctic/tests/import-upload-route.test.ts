import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * An agent's recording upload (`upload_recording`): the signed token stands in for the session, the browser's chunk
 * receiver does the rest, and the proxy lets the route answer JSON instead of a sign-in redirect.
 */

const mocks = vi.hoisted(() => ({
  receiveImportChunk: vi.fn(),
  isDeactivated: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("next-auth", () => ({ default: () => ({ auth: () => undefined }) }));
vi.mock("@/auth.config", () => ({ default: {} }));
vi.mock("@/lib/import/handlers", () => ({ receiveImportChunk: mocks.receiveImportChunk }));
vi.mock("@/lib/members", () => ({ isDeactivated: mocks.isDeactivated }));

const SECRET = "a-session-secret-of-at-least-32-chars-0123456789abcdef";
process.env.AUTH_SECRET = SECRET;

const { PUT } = await import("@/app/api/meetings/import/upload/[token]/route");
const { mintUploadToken } = await import("@/lib/import/upload-token");
const { config } = await import("@/proxy");

const put = (token: string) =>
  PUT(new Request(`https://arctic.test/api/meetings/import/upload/${token}?offset=0`, { method: "PUT", body: "bytes" }), {
    params: Promise.resolve({ token }),
  });

describe("PUT /api/meetings/import/upload/<token>", () => {
  beforeEach(() => {
    mocks.receiveImportChunk.mockReset().mockResolvedValue(Response.json({ receivedBytes: 5, state: "queued" }));
    mocks.isDeactivated.mockReset().mockResolvedValue(false);
  });

  it("hands the chunk to the browser's receiver as the token's owner, for the token's import", async () => {
    const { token } = mintUploadToken({ meetingId: "m_1", userId: "usr_1", orgId: "org_1" }, SECRET);
    const res = await put(token);
    expect(res.status).toBe(200);
    const [ctx, , id] = mocks.receiveImportChunk.mock.calls[0]!;
    expect(ctx).toMatchObject({ userId: "usr_1", orgId: "org_1" });
    expect(id).toBe("m_1");
  });

  it("refuses a forged or foreign token, and a switched-off account, without touching an import", async () => {
    const foreign = mintUploadToken({ meetingId: "m_1", userId: "usr_1", orgId: "org_1" }, "another-secret-entirely-of-32-chars-xxxxxxxx");
    expect((await put(foreign.token)).status).toBe(401);
    expect((await put("not-a-token")).status).toBe(401);

    mocks.isDeactivated.mockResolvedValue(true);
    const { token } = mintUploadToken({ meetingId: "m_1", userId: "usr_1", orgId: "org_1" }, SECRET);
    const res = await put(token);
    expect(res.status).toBe(401);
    expect((await res.json()).error).toMatch(/upload_recording/);
    expect(mocks.receiveImportChunk).not.toHaveBeenCalled();
  });

  it("is let through the proxy, while the browser's chunk route stays behind the session", () => {
    const [matcher] = config.matcher;
    const matched = (path: string) => new RegExp(`^${matcher}$`).test(path);
    expect(matched("/api/meetings/import/upload/abc.def")).toBe(false);
    expect(matched("/api/meetings/import/m_1/upload")).toBe(true);
    expect(matched("/api/meetings/import")).toBe(true);
  });
});
