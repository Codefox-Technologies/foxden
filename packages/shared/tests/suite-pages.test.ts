import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { SUITE_PAGES } from "../src/apps/pages.ts";
import { SUITE_APPS } from "../src/apps/registry.ts";
import { ACCESS_SETTINGS_IA } from "../src/access/ia.ts";

/**
 * A page another app's ⌘K offers must still be a page in its own product: a renamed route would
 * otherwise be a row in eight palettes that opens a 404. Next products are read from their app
 * directories (route groups dropped); Pulse's web app is a Vite router, read from its route table.
 */

const repo = resolve(import.meta.dirname, "../../..");
const NEXT_APP_DIRS: Record<string, string> = {
  recall: "products/arctic/app",
  fennec: "products/crm/src/app",
  corsac: "products/corsac/app",
  pampas: "products/pampas/app",
  communications: "products/communications/app",
  cape: "products/cape/app",
  library: "products/library/app",
  management: "products/admin/apps/auth/src/app",
};
const PULSE_ROUTER = "products/pulse/apps/web/src/router.tsx";
/** Arctic's settings are one dynamic route, `/settings/[section]`, with one section per slug in this list. */
const ARCTIC_SECTIONS = "products/arctic/components/settings/sections.tsx";

/**
 * A fixed page under a dynamic route: the route exists and the product's own list names the word, or draws its
 * People, Company and Sharing pages from the suite's access list (`ACCESS_SETTINGS_IA`) and the word is one of those.
 */
function fixedSegmentPage(app: string, path: string, known: Set<string> | null): boolean {
  if (app !== "recall" || !known?.has("/settings/[section]")) return false;
  const slug = /^\/settings\/([a-z-]+)$/.exec(path)?.[1];
  if (!slug) return false;
  const source = readFileSync(join(repo, ARCTIC_SECTIONS), "utf8");
  return source.includes(`slug: "${slug}"`) || (source.includes("ACCESS_SETTINGS_IA.map(") && ACCESS_SETTINGS_IA.some((s) => s.slug === slug));
}

function nextPaths(dir: string): Set<string> {
  const out = new Set<string>();
  const walk = (at: string) => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      if (entry.isDirectory()) walk(join(at, entry.name));
      else if (/^page\.(tsx|ts|jsx|js)$/.test(entry.name)) {
        const segments = relative(dir, at).split(sep).filter((s) => s && !/^\(.*\)$/.test(s));
        out.add(`/${segments.join("/")}`);
      }
    }
  };
  walk(dir);
  return out;
}

describe("suite pages", () => {
  it("names only apps in the registry, each page once", () => {
    const ids = new Set(SUITE_APPS.map((a) => a.id));
    for (const [app, pages] of Object.entries(SUITE_PAGES)) {
      expect(ids.has(app as never), app).toBe(true);
      const paths = pages!.map((p) => p.path);
      expect(new Set(paths).size, app).toBe(paths.length);
      for (const p of pages!) {
        expect(p.path.startsWith("/"), `${app} ${p.path}`).toBe(true);
        expect(p.label.trim(), `${app} ${p.path}`).not.toBe("");
        expect(`${p.label} ${(p.search ?? []).join(" ")}`, `${app} ${p.path}`).not.toMatch(/—/);
      }
    }
  });

  it("every page is still a page in its product", () => {
    const missing: string[] = [];
    for (const [app, pages] of Object.entries(SUITE_PAGES)) {
      const dir = NEXT_APP_DIRS[app];
      // Pulse's source is held back from the public copy of the repository: its pages are checked here only.
      if (app === "pulse" && !existsSync(join(repo, PULSE_ROUTER))) continue;
      const pulse = app === "pulse" ? readFileSync(join(repo, PULSE_ROUTER), "utf8") : "";
      const known = dir && existsSync(join(repo, dir)) ? nextPaths(join(repo, dir)) : null;
      for (const { path } of pages!) {
        const bare = path.split("?")[0]!;
        // Pulse nests its console's routes: `/console/plan` is `path: '/plan'` under `path: '/console'`.
        const leaf = bare.replace(/^\/console(?=\/)/, "");
        const found =
          app === "pulse" ? pulse.includes(`path: '${leaf}'`) && (leaf === bare || pulse.includes("path: '/console'")) : known?.has(bare) || fixedSegmentPage(app, bare, known);
        if (!found) missing.push(`${app} ${path}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it("every page a person opens from a product's menus is offered, or is named here as left out", () => {
    // The rule in pages.ts's header, written down per page so a new page is a decision, not a silent gap: until
    // eight of Library's pages and Admin's profile were in no palette, and nothing noticed.
    const LEFT_OUT: Readonly<Record<string, Readonly<Record<string, string>>>> = {
      recall: { "/connect": "a calendar connect handoff", "/onboarding": "first run", "/settings": "redirects to a section", "/signin": "sign-in" },
      fennec: {
        // Off on a new install (DISABLED_MODULES=acquisition): another app could only offer a dead link.
        "/acquisition": "an optional module, off unless the server switches it on; Fennec's rail lists it then",
        "/acquisition/campaigns": "an optional module, off unless the server switches it on",
        "/acquisition/campaigns/new": "an optional module, off unless the server switches it on",
        // The browser extension's: the public copy does not carry it (products/crm/src/modules/integrations/linkedin-capture.ts).
        "/leads/capture": "opened by the LinkedIn extension or bookmarklet with a profile in its address",
        "/login": "sign-in",
        "/overview/detail": "a filtered list reached from Overview's figures",
        "/portal": "the partner portal",
        "/portal/account": "the partner portal",
        "/portal/earnings": "the partner portal",
        "/portal/forgot-password": "the partner portal",
        "/portal/leads/new": "the partner portal",
        "/portal/login": "the partner portal",
        "/portal/referrals": "the partner portal",
        "/portal/set-password": "the partner portal",
        "/settings/mcp": "the browser extension's keys, absent where the extension is not offered",
      },
      corsac: { "/": "redirects to /documents", "/forgot-password": "password", "/limitations": "a public page", "/login": "sign-in", "/setup": "first boot", "/trust": "a public page" },
      pampas: { "/": "redirects to /forms", "/e": "a respondent's page", "/login": "sign-in", "/r": "a respondent's page", "/rights": "a public page", "/setup": "first boot", "/stop": "a respondent's page" },
      communications: { "/": "redirects to /inbox", "/forgot-password": "password", "/login": "sign-in", "/reset-password": "password", "/setup": "first boot" },
      cape: { "/": "redirects to /console", "/console/dial": "a click-to-call handoff that needs a number", "/login": "sign-in", "/setup": "first boot" },
      library: { "/clients": "redirects to the clients space", "/lab/editor": "a lab", "/lab/graph": "a lab", "/login": "sign-in", "/rooms/presets": "an old address, redirects", "/setup": "first boot" },
      management: {
        "/device": "a device sign-in step",
        "/oauth/authorize": "an assistant's consent step",
        "/signin": "sign-in",
        "/signout": "sign-out",
        "/welcome/closed": "first boot",
        "/welcome/continue": "first boot",
      },
    };
    const unlisted: string[] = [];
    const stale: string[] = [];
    for (const [app, dir] of Object.entries(NEXT_APP_DIRS)) {
      if (!existsSync(join(repo, dir))) continue;
      const offered = new Set((SUITE_PAGES[app as keyof typeof SUITE_PAGES] ?? []).map((p) => p.path.split("?")[0]));
      const left = LEFT_OUT[app] ?? {};
      // A record's page (a dynamic segment) is the search's job, and `_` folders are private to Next.
      const pages = [...nextPaths(join(repo, dir))].filter((p) => !p.split("/").some((s) => s.startsWith("[") || s.startsWith("_")));
      for (const page of pages) if (!offered.has(page) && !(page in left)) unlisted.push(`${app} ${page}`);
      for (const page of Object.keys(left)) if (!pages.includes(page)) stale.push(`${app} ${page}`);
    }
    expect(unlisted, "add the page to SUITE_PAGES, or to LEFT_OUT with the reason").toEqual([]);
    expect(stale, "this page is gone: drop it from LEFT_OUT").toEqual([]);
  });
});
