import { describe, expect, it, vi } from "vitest";

vi.mock("@/db/client", () => ({ db: {} }));

const { planReach } = await import("./reach");

/**
 * A live grant AND a linked account AND a known origin. Anything short of all three is skipped: silent in
 * `tools/list`, explained if called.
 */
describe("planReach", () => {
  const origins: Record<string, string> = {
    recall: "https://meet.codefox.ai",
    fennec: "https://crm.codefox.ai/",
    corsac: "https://sign.codefox.ai",
    pampas: "https://forms.codefox.ai",
    communications: "https://support.codefox.ai",
    library: "https://library.codefox.ai",
    cape: "https://calls.codefox.ai",
  };

  it("reaches granted, linked products on their TOOL_BACKENDS path, and says why it skips the rest", () => {
    const plan = planReach({
      grants: [{ app: "recall" }, { app: "fennec" }, { app: "pampas" }, { app: "pulse" }, { app: "management" }],
      linkedApps: new Set(["recall", "fennec", "pulse"] as const),
      origin: (app) => origins[app] ?? null,
    });
    expect(plan.upstreams).toEqual([
      { app: "recall", prefix: "arctic", url: "https://meet.codefox.ai/api/suite/tools" },
      { app: "fennec", prefix: "fennec", url: "https://crm.codefox.ai/api/suite/tools" },
    ]);
    expect(plan.skipped).toEqual([
      { app: "corsac", prefix: "corsac", reason: "no_grant" },
      { app: "pampas", prefix: "pampas", reason: "not_linked" },
      { app: "pulse", prefix: "pulse", reason: "not_configured" },
      // Granted nothing here, so it is skipped for that reason and not absent.
      { app: "communications", prefix: "culpeo", reason: "no_grant" },
      { app: "library", prefix: "library", reason: "no_grant" },
      { app: "cape", prefix: "cape", reason: "no_grant" },
    ]);
  });

  it("requires a Sechura grant and link and forwards the restricted guest level", () => {
    const origin = (app: string) => app === "sechura" ? "https://work.example" : null;
    const grants = [{ app: "sechura" as const, role: "guest" }];
    const linkedApps = new Set(["sechura"] as const);
    expect(planReach({ grants, linkedApps, origin }).upstreams).toEqual([
      { app: "sechura", prefix: "sechura", url: "https://work.example/api/suite/tools", role: "guest" },
    ]);
    expect(planReach({ grants, linkedApps: new Set(), origin }).upstreams).toEqual([]);
    expect(planReach({ grants: [], linkedApps, origin }).upstreams).toEqual([]);
    expect(planReach({ grants, linkedApps, origin: () => null }).upstreams).toEqual([]);
  });

  it("reaches Cape like every other product: its grant, its link, its origin, on the registry's /api/suite/tools", () => {
    const plan = planReach({
      grants: [{ app: "cape", role: "member" }],
      linkedApps: new Set(["cape"] as const),
      origin: (app) => (app === "cape" ? "https://calls.codefox.ai/" : null),
    });
    expect(plan.upstreams).toEqual([{ app: "cape", prefix: "cape", url: "https://calls.codefox.ai/api/suite/tools", role: "member" }]);
    expect(planReach({ grants: [{ app: "cape" }], linkedApps: new Set(), origin: () => "https://calls.codefox.ai" }).skipped)
      .toContainEqual({ app: "cape", prefix: "cape", reason: "not_linked" });
  });

  it("reaches Growth for a person granted it, and lists its tools as growth_*; none of them for a person it does not", async () => {
    const { handleSuiteMessage, ToolCache } = await import("./gateway");
    const origin = (app: string) => (app === "growth" ? "https://growth.codefox.ai/" : (origins[app] ?? null));
    const asked: string[] = [];
    const fetchImpl = (async (url: string) => {
      asked.push(url);
      if (url !== "https://growth.codefox.ai/api/suite/tools") return new Response("no", { status: 404 });
      const tools = ["whoami", "list_members"].map((name) => ({ name, description: `does ${name}`, inputSchema: { type: "object", properties: {} } }));
      return Response.json({ result: { tools } });
    }) as unknown as typeof fetch;
    const listed = async (grants: Array<{ app: "growth" | "fennec"; role?: string }>) => {
      const plan = planReach({ grants, linkedApps: new Set(grants.map((g) => g.app)), origin });
      const res = (await handleSuiteMessage(
        { jsonrpc: "2.0", id: 1, method: "tools/list" },
        { identityId: "idn_mo", reach: async () => ({ ...plan, admin: null }), mint: async (app) => ({ ok: true, token: `jws-for-${app}` }), cache: new ToolCache(), listTimeoutMs: 50, callTimeoutMs: 50, fetchImpl },
      )) as { result: { tools: Array<{ name: string }> } };
      return { plan, names: res.result.tools.map((t) => t.name).filter((n) => n.startsWith("growth_")) };
    };

    const granted = await listed([{ app: "growth", role: "member" }]);
    expect(granted.plan.upstreams).toEqual([{ app: "growth", prefix: "growth", url: "https://growth.codefox.ai/api/suite/tools", role: "member" }]);
    expect(granted.names.sort()).toEqual(["growth_list_members", "growth_whoami"]);

    asked.length = 0;
    const other = await listed([{ app: "fennec" }]);
    expect(other.plan.skipped).toContainEqual({ app: "growth", prefix: "growth", reason: "no_grant" });
    expect(other.names).toEqual([]);
    expect(asked).not.toContain("https://growth.codefox.ai/api/suite/tools");
  });

  it("never lists Admin as an upstream — its tools run in-process", () => {
    const plan = planReach({
      grants: [{ app: "management" }],
      linkedApps: new Set(["management"] as const),
      origin: () => "https://admin.example.com",
    });
    expect(plan.upstreams).toEqual([]);
    expect(plan.skipped.map((s) => s.app)).not.toContain("management");
  });

  it("leaves out a product this deployment has neither an address nor a grant for: it is not installed here", () => {
    // This deployment runs no Pulse, and an agent told "ask for a Pulse grant" would offer to use it.
    const plan = planReach({ grants: [{ app: "fennec" }], linkedApps: new Set(["fennec"] as const), origin: (app) => origins[app] ?? null });
    expect(plan.skipped.map((s) => s.app)).not.toContain("pulse");
    expect(plan.skipped).toContainEqual({ app: "corsac", prefix: "corsac", reason: "no_grant" });
  });

  it("reaches nothing for somebody with no grants", () => {
    const plan = planReach({ grants: [], linkedApps: new Set(), origin: (app) => origins[app] ?? null });
    expect(plan.upstreams).toEqual([]);
    expect(plan.skipped.every((s) => s.reason === "no_grant")).toBe(true);
  });
});
