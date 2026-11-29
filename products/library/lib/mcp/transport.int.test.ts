import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi, onTestFinished } from "vitest";
import { modernRequestHeaders, modernRequestMeta } from "@codefox/shared/mcp/revision.ts";
import { trustTestIssuer } from "@/lib/test/suite-token";

/**
 * /api/mcp as the `foxden` gateway meets it, against a real database: the gateway's per-call token
 * is the only credential (no key, no OAuth), in every header the shared reader takes; the session `initialize` names;
 * a client on MCP 2026-07-28; the audit rail; and each person's rate limit. The token is signed by a throwaway issuer
 * (lib/test/suite-token.ts), a fresh one per call as the gateway signs them.
 */

const sign = await trustTestIssuer();

const { ensurePersonalSpace } = await import("@/lib/auth/provision");
const { getDb } = await import("@/lib/db/client");
const { mcpCallOut, mcpDisabledKeys, users, versions } = await import("@/lib/db/schema");
const { seedOrg, seedPerson } = await import("@/lib/test/shell-factories");
const { MCP_LIMIT, SUITE_GATEWAY_KEY_REF } = await import("./auth");
const mcp = await import("@/app/api/mcp/route");

const BASE = process.env.BASE_URL!.replace(/\/+$/, "");

let person: Awaited<ReturnType<typeof seedPerson>>;
let personal: string;

beforeAll(async () => {
  const org = await seedOrg();
  person = await seedPerson(org, { name: "Ada" });
  personal = await ensurePersonalSpace(getDb(), person);
});
afterAll(() => {
  delete process.env.CODEFOX_AUTH_ISSUER;
});

function rpc(body: Record<string, unknown>, headers: Record<string, string> = {}) {
  return mcp.POST(new Request(`${BASE}/api/mcp`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, ...body }) }));
}
const listSpaces = (headers: Record<string, string>) => rpc({ method: "tools/call", params: { name: "list_spaces", arguments: {} } }, headers);
/** The gateway's header for one call as `who`. */
const as = async (who: { id: string } = person) => ({ authorization: `Bearer ${await sign(who.id)}` });

describe("the gateway's token, the only credential", () => {
  it("works in each header the shared reader takes, and reaches the tools as the person", async () => {
    for (const header of ["authorization", "x-api-key", "x-auth-token"]) {
      const res = await listSpaces({ [header]: `Bearer ${await sign(person.id)}` });
      expect(res.status, header).toBe(200);
      expect(((await res.json()) as any).result.structuredContent.spaces.map((s: { id: string }) => s.id)).toEqual([personal]);
    }
  });

  it("refuses no credential, a key, and a switched-off person, with a bare challenge and nothing to discover", async () => {
    const anonymous = await listSpaces({});
    expect(anonymous.status).toBe(401);
    expect(anonymous.headers.get("www-authenticate")).toBe("Bearer");
    for (const bad of [`lbk_${"A".repeat(32)}`, `pfk_${"A".repeat(32)}`]) expect((await listSpaces({ authorization: `Bearer ${bad}` })).status).toBe(401);
    const leaving = await seedPerson(await seedOrg());
    expect((await listSpaces(await as(leaving))).status).toBe(200);
    await getDb().update(users).set({ deactivatedAt: new Date() }).where(eq(users.id, leaving.id));
    expect((await listSpaces(await as(leaving))).status).toBe(401);
  });
});

describe("the MCP session", () => {
  it("is named at initialize and recorded on each AI write the client makes in it", async () => {
    const init = await rpc({ method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } }, await as());
    const session = init.headers.get("mcp-session-id")!;
    expect(session).toMatch(/^mcs_[0-9A-Za-z]{16}$/);
    expect(((await init.json()) as any).result.serverInfo.name).toBe("library");

    const saved = await rpc(
      { method: "tools/call", params: { name: "save_page", arguments: { space: personal, title: "In a session", markdown: "x", base_version: null, idempotency_key: "s-1" } } },
      { ...(await as()), "mcp-session-id": session },
    );
    const pageId = ((await saved.json()) as any).result.structuredContent.page_id;
    expect((await getDb().select({ s: versions.mcpSessionId }).from(versions).where(eq(versions.pageId, pageId)))[0]!.s).toBe(session);
  });
});

describe("a client on MCP 2026-07-28 (no initialize, no Mcp-Session-Id)", () => {
  const meta = modernRequestMeta({ name: "modern-client", version: "1" });
  const modern = async (method: string, params: Record<string, unknown>, headers = modernRequestHeaders(method, params)) =>
    rpc({ method, params: { ...params, _meta: meta } }, { ...(await as()), ...headers });

  it("discovers the server, and its writes revert as the task they belong to", async () => {
    const found = await modern("server/discover", {});
    expect(found.status).toBe(200);
    const discovered = ((await found.json()) as any).result;
    expect(discovered).toMatchObject({ resultType: "complete", supportedVersions: expect.arrayContaining(["2026-07-28", "2025-06-18"]), capabilities: { tools: {} } });
    expect(discovered.instructions).toMatch(/start_ai_session/);

    const started = await modern("tools/call", { name: "start_ai_session", arguments: { idempotency_key: "modern-task" } });
    expect(started.headers.get("mcp-session-id")).toBeNull();
    const session = ((await started.json()) as any).result.structuredContent.session_id;
    const saved = await modern(
      "tools/call",
      { name: "save_page", arguments: { space: personal, title: "Modern task", markdown: "x", base_version: null, idempotency_key: "m-1", session_id: session } },
    );
    expect(saved.status).toBe(200);
    const result = ((await saved.json()) as any).result;
    expect(result).toMatchObject({ resultType: "complete", _meta: { "io.modelcontextprotocol/serverInfo": { name: "library" } } });
    expect((await getDb().select({ s: versions.mcpSessionId }).from(versions).where(eq(versions.pageId, result.structuredContent.page_id)))[0]!.s).toBe(session);
  });

  it("is refused with 400 when its headers disagree with its body, or it names a version Library does not speak", async () => {
    const params = { name: "list_spaces", arguments: {} };
    const mismatch = await modern("tools/call", params, { ...modernRequestHeaders("tools/call", params), "mcp-name": "save_page" });
    expect(mismatch.status).toBe(400);
    expect(((await mismatch.json()) as any).error.code).toBe(-32020);
    const unknown = await rpc(
      { method: "tools/list", params: { _meta: { ...meta, "io.modelcontextprotocol/protocolVersion": "2099-01-01" } } },
      { ...(await as()), "mcp-protocol-version": "2099-01-01", "mcp-method": "tools/list" },
    );
    expect(unknown.status).toBe(400);
    expect(((await unknown.json()) as any).error).toMatchObject({ code: -32022, data: { requested: "2099-01-01" } });
  });
});

describe("the audit rail", () => {
  it("records each call under the gateway and its person, and refuses the gateway once Admin's console disables it", async () => {
    const audited = await seedPerson(await seedOrg(), { name: "Audited" });
    await listSpaces(await as(audited));
    await vi.waitFor(async () => {
      const [row] = await getDb().select().from(mcpCallOut).where(sql`${mcpCallOut.payload} ->> 'identityRef' = ${audited.id}`);
      expect(row?.payload).toMatchObject({ app: "library", tool: "list_spaces", keyRef: SUITE_GATEWAY_KEY_REF, status: "succeeded" });
    });
    await getDb().insert(mcpDisabledKeys).values({ keyRef: SUITE_GATEWAY_KEY_REF, reason: "test", appliedAt: new Date() });
    onTestFinished(async () => void (await getDb().delete(mcpDisabledKeys).where(eq(mcpDisabledKeys.keyRef, SUITE_GATEWAY_KEY_REF))));
    const refused = ((await (await listSpaces(await as(audited))).json()) as any).result;
    expect(refused).toMatchObject({ isError: true });
    expect(refused.content[0].text).toMatch(/refused/);
  });
});

describe("the rate limit", () => {
  it("gives each person their budget of calls a minute, says so on every answer, and answers 429 past it", async () => {
    // The bucket refills continuously (two calls a second), so a loop slower than half a second on a
    // busy machine would earn a call back: hold the clock still while it runs.
    vi.useFakeTimers({ toFake: ["Date"] });
    onTestFinished(() => void vi.useRealTimers());
    const org = await seedOrg();
    const busy = await seedPerson(org, { name: "Busy" });
    const quiet = await seedPerson(org, { name: "Quiet" });
    const first = await rpc({ method: "ping" }, await as(busy));
    expect(first.status).toBe(200);
    expect(first.headers.get("ratelimit-limit")).toBe(String(MCP_LIMIT.max));
    expect(first.headers.get("ratelimit-remaining")).toBe(String(MCP_LIMIT.max - 1));
    for (let i = 1; i < MCP_LIMIT.max; i++) await rpc({ method: "ping" }, await as(busy));
    const over = await rpc({ method: "ping" }, await as(busy));
    expect(over.status).toBe(429);
    expect(Number(over.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(await over.json()).toMatchObject({ error: "rate_limited" });
    // Another person through the same gateway has their own budget.
    expect((await rpc({ method: "ping" }, await as(quiet))).status).toBe(200);
  });
});
