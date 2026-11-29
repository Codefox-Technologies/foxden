import { NextRequest } from "next/server";
import { afterEach, describe, expect, it } from "vitest";
import { OPTIONAL_MODULES } from "@/config/env";
import { MODULE_PATHS, config, proxy, refuseSwitchedOffModule } from "./proxy";

/**
 * The outer module gate, which had no test at all.
 *
 * It is the only thing in the product that can actually SET a 404 status for a
 * switched-off module — a `notFound()` in a nested layout renders the 404 UI
 * with a 200, because `(crm)/layout.tsx` has already begun streaming — and the
 * only thing covering `/api` and the partner portal, neither of which has a
 * layout above it. Six modules' worth of route protection rested on ninety-nine
 * untested lines.
 *
 * Everything here is a pure function of a URL and `process.env`, which is why
 * it is worth testing and why it costs nothing to.
 */

const saved = process.env.DISABLED_MODULES;
afterEach(() => {
  if (saved === undefined) delete process.env.DISABLED_MODULES;
  else process.env.DISABLED_MODULES = saved;
});

const ask = (path: string) => refuseSwitchedOffModule(new NextRequest(new URL(`https://crm.test${path}`)));
const off = (...modules: string[]) => {
  process.env.DISABLED_MODULES = modules.join(",");
};

/** Every path prefix the proxy knows, by the module that owns it. */
const PATHS: Record<string, string[]> = {
  acquisition: ["/acquisition", "/acquisition/campaigns", "/api/acquisition", "/api/acquisition/runs"],
  partners: [
    "/partners",
    "/partners/prt_1",
    "/partner-leads",
    "/partner-leads/pl_1",
    // The externally-reachable half, and the one with no route guard behind it
    // — the portal has its own layout and shares nothing with `(crm)`.
    "/portal",
    "/portal/login",
    "/api/partners",
    "/api/partners/x",
    "/api/partner-leads",
    "/api/partner-leads/x",
  ],
  sequences: ["/sequences", "/sequences/seq_1"],
  catalogue: ["/settings/catalogue", "/settings/catalogue/import"],
  winBack: ["/deals/win-back"],
  // The panel is drawn by the layout; the module's routes are its API.
  copilot: ["/api/copilot", "/api/copilot/turn", "/api/copilot/threads/cpt_1", "/api/copilot/proposals/cpm_1"],
  // The client record's cards are drawn by the company and deal pages; its routes are the upload and the download.
  documents: ["/api/client-documents", "/api/client-documents/dcv_1/file", "/api/files", "/api/files/dcv_1"],
  // `insights` deliberately owns no route. The dashboard is pipeline and
  // revenue reporting that every instance keeps; what the module gates is the
  // five Claude panels on it, the predictions and the nightly narrative — the
  // spend, not the page.
};

describe("the default instance", () => {
  it("refuses nothing when DISABLED_MODULES is unset", () => {
    delete process.env.DISABLED_MODULES;
    for (const paths of Object.values(PATHS)) {
      for (const path of paths) expect(ask(path), path).toBeUndefined();
    }
  });

  it("refuses nothing when DISABLED_MODULES is blank or whitespace", () => {
    for (const blank of ["", "   ", ","]) {
      off(blank);
      expect(ask("/partners")).toBeUndefined();
    }
  });
});

describe("a switched-off module", () => {
  for (const [module, paths] of Object.entries(PATHS)) {
    it(`404s every ${module} path, and only those`, () => {
      off(module);
      for (const path of paths) {
        const res = ask(path);
        expect(res?.status, `${path} should be refused`).toBe(404);
      }
      // Core is not switchable, and one module going dark must not take
      // another with it.
      for (const [other, otherPaths] of Object.entries(PATHS)) {
        if (other === module) continue;
        for (const path of otherPaths) expect(ask(path), `${path} is not ${module}`).toBeUndefined();
      }
      for (const core of ["/leads", "/deals", "/contacts", "/companies", "/tasks", "/reports", "/settings"]) {
        expect(ask(core), core).toBeUndefined();
      }
    });
  }

  it("takes several at once", () => {
    off("partners", "sequences");
    expect(ask("/partners")?.status).toBe(404);
    expect(ask("/sequences")?.status).toBe(404);
    expect(ask("/acquisition")).toBeUndefined();
  });

  it("leaves the dashboard alone, whatever insights is set to", () => {
    off("insights");
    expect(ask("/dashboard")).toBeUndefined();
    expect(ask("/dashboard/anything")).toBeUndefined();
  });

  it("answers in plain text, because the styled 404 lives behind a layout it is not reaching", async () => {
    off("partners");
    const res = ask("/partners")!;
    expect(res.headers.get("content-type")).toMatch(/text\/plain/);
    expect(await res.text()).toMatch(/not found/i);
  });
});

/**
 * The two ways a prefix table goes wrong quietly. Neither is visible in a
 * screenshot and neither breaks a type.
 */
describe("the prefix table itself", () => {
  it("matches on path segments, not on string prefixes", () => {
    off("winBack");
    // `/deals/win-back` is refused; `/deals/win-backlog` and `/deals/dl_1` are
    // different paths that merely start with the same characters.
    expect(ask("/deals/win-back")?.status).toBe(404);
    expect(ask("/deals/win-back/dl_1")?.status).toBe(404);
    expect(ask("/deals/win-backlog")).toBeUndefined();
    expect(ask("/deals/dl_1")).toBeUndefined();

    off("partners");
    expect(ask("/partners")?.status).toBe(404);
    expect(ask("/partnership-leads-example.csv")).toBeUndefined();
  });

  it("has a matcher that routes every prefix in the table", () => {
    // A prefix in the table that the matcher does not route is a gate that
    // never runs — the module stays reachable and nothing says so. Read off
    // MODULE_PATHS rather than off the cases above, which cover one prefix per
    // module and would have left `/portal` and the four `/api/*` entries — the
    // ones with no route guard behind them at all — unchecked.
    const routed = config.matcher.map((m) => new RegExp(`^${m}$`));
    for (const [prefix] of MODULE_PATHS) {
      for (const path of [prefix, `${prefix}/x`]) {
        expect(routed.some((r) => r.test(path)), `${path} is in the table but not routed by config.matcher`).toBe(true);
      }
    }
  });

  it("tests a path for every prefix in the table", () => {
    // And the cases above have to reach all of them, or a prefix can be broken
    // without anything here going red.
    const asked = Object.values(PATHS).flat();
    for (const [prefix] of MODULE_PATHS) {
      expect(asked, `no case exercises ${prefix}`).toContain(prefix);
    }
  });

  it("covers every optional module that gates a route", () => {
    // Adding a module to OPTIONAL_MODULES without adding its paths here leaves
    // the only status-setting gate blind to it. A module that gates no route at
    // all says so here, by name, so "I forgot" and "it has none" cannot look
    // the same.
    const ROUTELESS = new Set(["insights"]);
    for (const module of OPTIONAL_MODULES) {
      if (ROUTELESS.has(module)) {
        expect(Object.keys(PATHS), `${module} gates a route after all`).not.toContain(module);
        continue;
      }
      expect(Object.keys(PATHS), `${module} has no paths in the proxy`).toContain(module);
      off(module);
      expect(ask(PATHS[module]![0]!)?.status, `${module} is not refused`).toBe(404);
    }
  });
});

/** The path header `requireUser` reads to build `/login?next=`. */
describe("the requested-path header", () => {
  it("forwards the path and query, minus _rsc, on a page that is not refused", () => {
    delete process.env.DISABLED_MODULES;
    const res = proxy(new NextRequest(new URL("https://crm.test/deals/dl_1?tab=notes&_rsc=x")));
    expect(res.headers.get("x-middleware-request-x-codefox-request-path")).toBe("/deals/dl_1?tab=notes");
  });

  it("overwrites a value the browser sent under the same name", () => {
    const res = proxy(
      new NextRequest(new URL("https://crm.test/contacts"), { headers: { "x-codefox-request-path": "//evil.example" } }),
    );
    expect(res.headers.get("x-middleware-request-x-codefox-request-path")).toBe("/contacts");
  });

  it("still refuses a switched-off module first", () => {
    off("partners");
    expect(proxy(new NextRequest(new URL("https://crm.test/partners"))).status).toBe(404);
  });
});
