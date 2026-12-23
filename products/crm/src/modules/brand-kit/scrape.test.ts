import { beforeEach, describe, expect, it, vi } from "vitest";

const pages = new Map<string, string>();
vi.mock("@/common/outbound", () => ({ hostIsSafe: async () => true, ssrfSafeAgent: undefined }));
vi.mock("@/config/env", () => ({ env: () => ({ APP_ORIGIN: "https://crm.example.com" }) }));
const { scrapeBrandKit } = await import("./scrape");

beforeEach(() => {
  pages.clear();
  vi.stubGlobal("fetch", async (url: string) => (pages.has(url) ? new Response(pages.get(url), { headers: { "content-type": "text/html" } }) : new Response(null, { status: 404 })));
});

describe("reading a company's home page", () => {
  it("reads its name, colours and logo", async () => {
    pages.set("https://quarry.example/", '<title>Quarry</title><meta property="og:site_name" content="Quarry"><style>a{color:#1144aa}</style><header><img src="/logo.png" alt="logo"></header>');
    expect(await scrapeBrandKit("https://quarry.example/")).toMatchObject({ ok: true, kit: { siteName: "Quarry", colors: { primary: "#1144aa" }, logo: { url: "https://quarry.example/logo.png" } } });
  });

  it.each([
    ["tags inside tags", "<b>".repeat(400_000)],
    ["a tag that never ends", "<meta ".repeat(200_000)],
    ["titles that never end", "<title>".repeat(200_000)],
    ["one long word in its styles", `<style>${"-".repeat(400_000)}</style>`],
  ])("gives up on a page made to be slow: %s", async (_what, html) => {
    pages.set("https://slow.example/", html);
    const started = performance.now();
    expect(await scrapeBrandKit("https://slow.example/")).toMatchObject({ ok: false, reason: "error" });
    expect(performance.now() - started).toBeLessThan(8_000);
  }, 30_000);
});
