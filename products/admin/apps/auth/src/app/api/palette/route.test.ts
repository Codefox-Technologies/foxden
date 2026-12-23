import { expect, it, vi } from "vitest";
import type { GatewayDeps } from "@/suite-mcp/gateway";

/** What a page's script can post: a write runs by a card's id and by nothing else in the body. */

const ran: string[] = [];
const TOOL = { name: "add_note", annotations: { readOnlyHint: false, destructiveHint: false }, inputSchema: { type: "object", properties: { body: { type: "string" } }, required: ["body"] } };

vi.mock("@/db/client", () => ({ db: {} }));
vi.mock("@/config/env", () => ({ env: () => ({ APP_ORIGIN: "https://admin.example.com" }), configuredProviders: () => [] }));
vi.mock("@/lib/session", () => ({ getCurrentIdentity: async () => ({ identityId: "id_1", name: "Sam", email: "sam@example.com" }) }));
vi.mock("@/modules/llm/complete", () => ({ completeForApp: vi.fn() }));
vi.mock("@/modules/llm/keys", () => ({ loadStoredProviderKeys: vi.fn() }));
vi.mock("@/modules/llm/limits", () => ({ resolveAppLimits: vi.fn() }));
vi.mock("@/modules/llm/policy", () => ({ resolveRouting: vi.fn() }));
vi.mock("@/modules/mcp-keys/service", () => ({
  createSuiteKey: async () => ({ row: { id: "k_1" } }),
  listMcpKeys: async () => [],
  maySuiteConnect: async () => true,
  suiteCallerByKeyId: async () => ({ ok: true, caller: {} }),
}));
vi.mock("@/suite-mcp/deps", () => ({
  suiteGatewayDeps: (_caller: unknown, { cache }: { cache: GatewayDeps["cache"] }): Partial<GatewayDeps> => ({
    identityId: "id_1",
    cache,
    reach: async () => ({ upstreams: [{ app: "fennec", prefix: "fennec", url: "https://crm.example.com/api/suite/tools" }], skipped: [], admin: null }) as never,
    mint: async () => ({ ok: true, token: "t" }) as never,
    enforce: async () => null,
    fetchImpl: (async (_url: unknown, init: { body: string }) => {
      const { method, params } = JSON.parse(init.body);
      if (method === "tools/call") ran.push(params.arguments.body);
      return Response.json({ result: method === "tools/list" ? { tools: [TOOL] } : { content: [{ type: "text", text: "{}" }] } });
    }) as never,
  }),
}));

const { POST } = await import("./route");
const post = async (body: unknown) =>
  (await POST(new Request("https://admin.example.com/api/palette", { method: "POST", headers: { origin: "https://admin.example.com" }, body: JSON.stringify(body) }))).json();

it("does not run a write sent as confirmed, only the id of its card, once", async () => {
  const write = { op: "run", tool: "fennec_add_note", arguments: { body: "Called" } };
  const answer = await post({ ...write, confirmed: true });
  expect(answer).toMatchObject({ needsConfirm: true, card: { fields: [{ value: "Called" }] } });
  expect(ran).toEqual([]);
  // Whatever else travels with the id is not read.
  const click = { ...write, arguments: { body: "Something else" }, confirm: { id: answer.card.id } };
  expect(await post(click)).toMatchObject({ ok: true });
  await post(click);
  expect(ran).toEqual(["Called"]);
});
