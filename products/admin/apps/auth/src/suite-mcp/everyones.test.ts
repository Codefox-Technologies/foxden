import { beforeEach, expect, it, vi } from "vitest";

/** Somebody with no access to Admin gets their own bell and the bug report, and nothing else of it. */

const role = vi.hoisted(() => ({ held: null as string | null }));
const asked = vi.hoisted(() => [] as unknown[][]);
const kept = vi.hoisted(() => [] as unknown[]);
vi.mock("server-only", () => ({}));
vi.mock("@/db/client", () => ({ db: {} }));
vi.mock("@/config/env", () => ({ env: () => ({ APP_ORIGIN: "https://admin.test" }), bugReportDestination: () => ({ url: "https://pulse.test", secret: "0123456789abcdef" }) }));
vi.mock("./reach", () => ({ resolveReach: async () => ({ upstreams: [], skipped: [], managementRole: role.held }) }));
vi.mock("./token", () => ({ createSuiteMinter: () => async () => ({ ok: false, reason: "none" }) }));
vi.mock("@/modules/orgs/service", async (original) => ({ ...(await original<object>()), outsideWaits: async () => true, suiteRunWithoutAsking: async () => true }));
vi.mock("@/modules/suite-waiting/service", () => ({ keepCall: async (_db: unknown, _caller: unknown, call: unknown) => ({ id: `hld_${kept.push(call)}`, again: false }), listKept: async () => [] }));
vi.mock("@/modules/mcp-events/service", async (original) => ({ ...(await original<object>()), readAdminDirectiveState: async () => ({ keyParked: false, toolDisabled: false }), recordAdminMcpCall: async () => {} }));
vi.mock("@codefox/shared/contracts/mcp-events-client.ts", async (original) => ({ ...(await original<object>()), shouldRefuseMcpCall: () => ({ refuse: false }) }));
vi.mock("@/modules/audit/service", () => ({ writeAudit: async () => {} }));
vi.mock("@/modules/suite-inbox/service", () => ({
  suiteFeed: async (...args: unknown[]) => (asked.push(["feed", ...args]), { data: [], unread: 0 }),
  suiteSettle: async (...args: unknown[]) => (asked.push(["settle", ...args]), 1),
  suitePreferences: async () => ({ topics: [] }),
  applySuitePreferences: async () => {},
}));

const { suiteGatewayDeps } = await import("./deps");
const { callTool } = await import("./call");
const { ToolCache } = await import("./listing");

const caller = { keyId: "mck_1", identityId: "idn_me", email: "me@acme.test", name: "Me", orgId: "org_1" };
const deps = () => suiteGatewayDeps(caller as never, { cache: new ToolCache(), assistant: true });
const call = (name: string, args: Record<string, unknown> = {}) => callTool(name, args, deps(), Date.now) as Promise<{ isError?: boolean; content: { text: string }[] }>;
const listed = async () => (await (await deps().reach()).admin!.list()).map((tool) => tool.name).sort();

beforeEach(() => {
  role.held = null;
  asked.length = 0;
  kept.length = 0;
});

it("lists only what is everybody's, and all of Admin for an Owner", async () => {
  expect(await listed()).toEqual(["clear_my_notifications", "get_my_notification_preferences", "list_my_notifications", "mark_my_notifications_read", "report_bug", "set_my_notification_preferences"]);
  role.held = "owner";
  expect((await listed()).length).toBeGreaterThan(50);
});

it("reads and settles the caller's own bell, whoever the call names", async () => {
  expect((await call("admin_list_my_notifications", { identityId: "idn_other" })).isError).not.toBe(true);
  await call("admin_mark_my_notifications_read", { ids: ["fennec:1"] });
  expect(asked.map((a) => a[1])).toEqual(["idn_me", "idn_me"]);
});

it("refuses the console's tools, and keeps none of them for a person to approve", async () => {
  for (const name of ["admin_list_people", "admin_get_company", "admin_invite_person", "admin_grant_app", "admin_nothing"]) {
    const answer = await call(name, { email: "a@acme.test", send: true });
    expect([name, answer.isError, answer.content[0]!.text]).toEqual([name, true, expect.stringContaining("need a Foxden Admin")]);
  }
  expect(kept).toEqual([]);
});
