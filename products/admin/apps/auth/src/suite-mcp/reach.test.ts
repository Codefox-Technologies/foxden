import { describe, expect, it, vi } from "vitest";

vi.mock("@/db/client", () => ({ db: {} }));

const { planReach } = await import("./reach");

/**
 * Which products the gateway reaches for one person: a live grant AND a linked
 * account AND a known origin. Anything short of all three is skipped — silent
 * in `tools/list`, explained if called.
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

  it("reaches granted, linked products on their MCP_SERVERS path, and says why it skips the rest", () => {
    const plan = planReach({
      grants: [{ app: "recall" }, { app: "fennec" }, { app: "pampas" }, { app: "pulse" }, { app: "management" }],
      linkedApps: new Set(["recall", "fennec", "pulse"] as const),
      origin: (app) => origins[app] ?? null,
    });
    expect(plan.upstreams).toEqual([
      { app: "recall", prefix: "arctic", url: "https://meet.codefox.ai/api/mcp" },
      // Fennec's path is /mcp (nginx maps it), taken from the registry.
      { app: "fennec", prefix: "fennec", url: "https://crm.codefox.ai/mcp" },
    ]);
    expect(plan.skipped).toEqual([
      { app: "corsac", prefix: "corsac", reason: "no_grant" },
      { app: "pampas", prefix: "pampas", reason: "not_linked" },
      { app: "pulse", prefix: "pulse", reason: "not_configured" },
      // Culpeo joined the fleet and the gateway on 2026-10-30; this fixture grants it nothing, so it is skipped
      // for the first reason rather than being absent, which is exactly the behaviour a new product should get.
      { app: "communications", prefix: "culpeo", reason: "no_grant" },
      { app: "library", prefix: "library", reason: "no_grant" },
      { app: "cape", prefix: "cape", reason: "no_grant" },
    ]);
  });

  it("reaches Cape like every other product: its grant, its link, its origin, on the registry's /api/mcp", () => {
    const plan = planReach({
      grants: [{ app: "cape", role: "member" }],
      linkedApps: new Set(["cape"] as const),
      origin: (app) => (app === "cape" ? "https://calls.codefox.ai/" : null),
    });
    expect(plan.upstreams).toEqual([{ app: "cape", prefix: "cape", url: "https://calls.codefox.ai/api/mcp", role: "member" }]);
    expect(planReach({ grants: [{ app: "cape" }], linkedApps: new Set(), origin: () => "https://calls.codefox.ai" }).skipped)
      .toContainEqual({ app: "cape", prefix: "cape", reason: "not_linked" });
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
    // The demo runs no Pulse. Told "ask for a Pulse grant", a cold agent offered to file follow-ups there.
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
