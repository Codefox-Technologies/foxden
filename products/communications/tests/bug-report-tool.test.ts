import type { ToolRegistrar } from "@/lib/mcp/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { StaffUser } from "@/lib/auth/types";
import type { Database } from "@/lib/db/client";

/**
 * `report_bug` — the rail's Report a bug dialog, as a tool.
 *
 * Two things here are security claims rather than conveniences, and both are asserted: the reporter is the
 * session's and cannot be passed in, and the product the report is filed against is stamped, not argued. The
 * third is plumbing that fails quietly if it is wrong — a report the intake refused must not read as filed.
 *
 * The relay itself is `@codefox/shared/contracts/bug-report`, tested on its own side; it is faked here so this
 * stays a unit test with no network and no signing secret.
 */

const relay = vi.fn();
const destination = vi.fn();

vi.mock("@codefox/shared/contracts/bug-report", () => ({ relayBugReport: (options: unknown) => relay(options) }));
vi.mock("@/lib/config", () => ({
  bugReportDestination: () => destination(),
  config: () => ({ BASE_URL: "https://agent.codefox.ai" }),
}));

const { registerAccountTools } = await import("@/lib/mcp/account-tools");

const ACTOR = { id: "11111111-1111-4111-8111-111111111111", email: "otis@codefox.ai", name: "Otis", role: "member", status: "active" } as StaffUser;

type Result = { isError?: boolean; structuredContent?: Record<string, unknown>; content: { text: string }[] };

function tool(actor: StaffUser = ACTOR) {
  let found: { schema: { parse(value: unknown): unknown }; handler: (args: unknown) => Promise<Result> } | undefined;
  const server = {
    registerTool: (name: string, config: { inputSchema: { parse(value: unknown): unknown } }, handler: (args: unknown) => Promise<Result>) => {
      if (name === "report_bug") found = { schema: config.inputSchema, handler };
    },
  } as unknown as ToolRegistrar;
  registerAccountTools(server, {} as Database, actor);
  return (args: Record<string, unknown>) => found!.handler(found!.schema.parse(args));
}

const REPORT = { kind: "bug", severity: "high", description: "The inbox filter forgets the assignee on reload." };
const errorOf = (result: Result) => JSON.parse(result.content[0]!.text).error as { code: string; message: string };

beforeEach(() => {
  relay.mockReset();
  destination.mockReset();
  destination.mockReturnValue({ origin: "https://pulse.codefox.ai", secret: "fake" });
  relay.mockResolvedValue({ status: 200, body: { ref: "CUL-999", duplicate: false } });
});

describe("report_bug", () => {
  it("files the report under the session's own identity, against this product", async () => {
    const result = await tool()(REPORT);
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toEqual({ ref: "CUL-999", duplicate: false });

    const sent = relay.mock.calls[0]![0] as { source: string; orgId: string; reporter: { email: string; name: string }; body: { context: { capturedAt: string } } };
    expect(sent.reporter).toEqual({ email: "otis@codefox.ai", name: "Otis" });
    expect(sent.source).toBe("communications");
    // The instance's own host as a tenant id, never the reporter's email domain.
    expect(sent.orgId).toBe("org_agent_codefox_ai");
    // Stamped here: the call is the capture.
    expect(Date.parse(sent.body.context.capturedAt)).toBeGreaterThan(Date.now() - 10_000);
  });

  it("will not take a reporter, a source or a capture time from its arguments", () => {
    // `.strict()` on the schema is what refuses it — and it refuses before the handler runs, which is why this
    // throws rather than answering with an error result.
    expect(() => tool()({ ...REPORT, reporter: { email: "someone@else.test" }, source: "crm", capturedAt: "2020-01-01T00:00:00.000Z" })).toThrow();
    expect(relay).not.toHaveBeenCalled();
  });

  it("refuses when the instance has no destination configured, rather than reporting success", async () => {
    destination.mockReturnValue(null);
    expect(errorOf(await tool()(REPORT)).code).toBe("bug_reporting_not_configured");
    expect(relay).not.toHaveBeenCalled();
  });

  it("says a report was not delivered when the intake did not take it", async () => {
    relay.mockResolvedValue({ status: 502, body: { error: "delivery_failed" } });
    const refused = errorOf(await tool()(REPORT));
    expect(refused.code).toBe("delivery_failed");
    expect(refused.message).toContain("Nothing was filed");
  });
});
