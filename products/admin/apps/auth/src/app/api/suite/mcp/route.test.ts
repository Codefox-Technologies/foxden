import { beforeEach, describe, expect, it, vi } from "vitest";
import { SUITE_LARGE_BODY_MAX_BYTES } from "@/suite-mcp/body";

/**
 * The suite route's body cap, with the database mocked away.
 * nginx's suite location now lets 40 MB through, so this route is what keeps
 * every call but Fennec's two document uploads at 1 MB, and it must decide
 * only after the caller is known.
 */

// Admin's console tools reach modules marked server-only (the Assistants and server pages' readers).
vi.mock("server-only", () => ({}));
vi.mock("@/db/client", () => ({ db: {} }));
vi.mock("@/config/env", () => ({ env: () => ({ MCP_DISABLED: false, APP_ORIGIN: "https://admin.test" }) }));
vi.mock("@/modules/mcp-events/service", () => ({
  readAdminDirectiveState: async () => ({
    keyDisabled: false,
    identityDisabled: false,
    toolDisabled: false,
    toolCallLimit: null,
    toolCallsToday: 0,
  }),
  recordAdminMcpCall: async () => undefined,
}));
const authenticateSuiteKey = vi.fn();
vi.mock("@/modules/mcp-keys/service", () => ({
  authenticateSuiteKey: (...args: unknown[]) => authenticateSuiteKey(...args),
}));
// Nobody is reachable, so a call that gets past the cap is answered "unknown
// tool" with a 200: the point is which calls get that far.
vi.mock("@/suite-mcp/reach", () => ({
  resolveReach: async () => ({ upstreams: [], skipped: [], managementRole: null }),
}));

const { POST } = await import("./route");

const callBody = (name: string, fileBytes: number) =>
  JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name, arguments: { companyId: "cmp_1", fileBase64: "A".repeat(fileBytes) } },
  });

const post = (body: BodyInit, headers: Record<string, string> = { authorization: "Bearer cfs_secret" }) =>
  POST(
    new Request("https://admin.test/api/suite/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body,
      duplex: "half",
    } as RequestInit),
  );

beforeEach(() => {
  authenticateSuiteKey.mockReset().mockResolvedValue({ keyId: "mck_1", identityId: "idn_mo" });
});

describe("POST /api/suite/mcp body cap", () => {
  it("takes a 3 MB fennec_add_document call past the 1 MB cap", async () => {
    const res = await post(callBody("fennec_add_document", 3_000_000));
    expect(res.status).toBe(200);
  });

  it("refuses the same body to another tool with 413 and says which tools may be larger", async () => {
    const res = await post(callBody("fennec_create_lead", 3_000_000));
    expect(res.status).toBe(413);
    expect((await res.json()).error.message).toContain("fennec_add_document");
  });

  it("refuses an unauthenticated large body with 401 before reading it", async () => {
    authenticateSuiteKey.mockResolvedValue(null);
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          pulled++;
          controller.enqueue(new Uint8Array(1024 * 1024));
          if (pulled * 1024 * 1024 > SUITE_LARGE_BODY_MAX_BYTES) controller.close();
        },
      },
      { highWaterMark: 0 },
    );
    const res = await post(body, { authorization: "Bearer cfs_wrong" });
    expect(res.status).toBe(401);
    expect(pulled).toBe(0);
  });

  it("refuses a body with no credential at all with 401, unread", async () => {
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>({ pull: () => void pulled++ }, { highWaterMark: 0 });
    const res = await post(body, {});
    expect(res.status).toBe(401);
    expect(pulled).toBe(0);
    expect(authenticateSuiteKey).not.toHaveBeenCalled();
  });
});

describe("POST /api/suite/mcp sessions (build phase release 4, item 6)", () => {
  const rpc = (method: string, params: Record<string, unknown> = {}, headers: Record<string, string> = {}) =>
    post(JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), { authorization: "Bearer cfs_secret", ...headers });

  it("names a session at initialize, a new one each time, and on no other answer", async () => {
    const init = { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } };
    const first = await rpc("initialize", init);
    const second = await rpc("initialize", init);
    expect(first.status).toBe(200);
    const id = first.headers.get("mcp-session-id");
    expect(id).toMatch(/^[\x21-\x7E]{16,128}$/);
    expect(second.headers.get("mcp-session-id")).not.toBe(id);
    expect((await rpc("tools/list", {}, { "mcp-session-id": id! })).headers.get("mcp-session-id")).toBeNull();
  });
});
