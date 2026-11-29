import { afterEach, describe, expect, it, vi } from "vitest";
import { poolRows } from "@/packages/brand/react/palette-rank";
import type { PaletteCommand } from "@/packages/brand/react/CommandPalette";
import { askSourceFor, pagesSourceFor, searchSourceFor } from "@/components/shell/LibraryShell";

const hit = (id: string, title: string) => ({ id, title, snippet: [{ text: "the pricing rules", hit: false }], space: { name: "Sales", slug: "sales" } });
const answer = (hits: unknown[]) => vi.fn(async () => new Response(JSON.stringify({ hits, total: hits.length }), { status: 200, headers: { "content-type": "application/json" } }));

/**
 * Ctrl K's own sources. The palette drops a found row that goes where a row it already lists does (it compares
 * addresses), and every page a person can read is listed by its title, so earlier no page was ever found by
 * its text: the row was dropped, and the listed one did not match the words typed.
 */
describe("Ctrl K finds a page by its text", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("a listed page found by its text alone is a row the palette keeps, opened by the shell", async () => {
    vi.stubGlobal("fetch", answer([hit("pge_1", "Discount policy"), hit("pge_2", "Pricing"), hit("pge_3", "Old notes")]));
    const opened: string[] = [];
    const listed = new Set(["pge_1", "pge_2"]);
    const rows = await searchSourceFor((id) => listed.has(id), (href) => opened.push(href))("pricing", new AbortController().signal);
    // Listed and its title holds the words: Ctrl K has it already, so it is not found twice.
    expect(rows.map((r) => r.id)).toEqual(["found:pge_1", "found:pge_3", "found:all"]);
    const [byText, unlisted, all] = rows;
    // Found by its text: no address for the palette to compare, so it survives beside the listed row.
    expect(byText!.href).toBeUndefined();
    byText!.run!();
    expect(opened).toEqual(["/p/pge_1"]);
    // A page the palette does not list keeps its address (Ctrl Enter opens it in a new tab).
    expect(unlisted!.href).toBe("/p/pge_3");
    expect(all!.href).toBe("/search?q=pricing");

    const commands: PaletteCommand[] = [{ id: "page:pge_1", group: "In your spaces", label: "Discount policy", href: "/p/pge_1" }];
    expect(poolRows(commands, rows).map((r) => r.id)).toEqual(["page:pge_1", "found:pge_1", "found:pge_3", "found:all"]);
  });

  it("counts the matches, not the way to the search page, and draws nothing when nothing matched", async () => {
    vi.stubGlobal("fetch", answer([hit("pge_3", "Old notes")]));
    const rows = await searchSourceFor(() => false)("pricing", new AbortController().signal);
    expect(rows.find((r) => r.id === "found:all")!.uncounted).toBe(true);
    expect(rows.find((r) => r.id === "found:pge_3")!.uncounted).toBeUndefined();
    // And "Found in pages 1" whose one row was the search page, with nothing found: no row, so the palette says so.
    vi.stubGlobal("fetch", answer([]));
    expect(await searchSourceFor(() => false)("zzzzqq", new AbortController().signal)).toEqual([]);
  });

  it("without a way to open, a found row keeps its address", async () => {
    vi.stubGlobal("fetch", answer([hit("pge_1", "Discount policy")]));
    const rows = await searchSourceFor(() => true)("pricing", new AbortController().signal);
    expect(rows[0]!.href).toBe("/p/pge_1");
  });
});

/**
 * Ctrl K's pages by name. The palette once held every page a person can read, sent with every screen; it asks the
 * server as they type now, and each page is still one row.
 */
describe("Ctrl K finds a page by its name", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("lists the pages the server names under In your spaces, each once", async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ pages: [{ id: "pge_1", title: "Discount policy", space: { name: "Sales" } }, { id: "pge_2", title: "Pricing policy", space: { name: "Sales" } }] }), { status: 200, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetch);
    const rows = await pagesSourceFor()("policy", new AbortController().signal);
    expect(String((fetch.mock.calls[0] as unknown[])[0])).toContain("/api/pages/titles?q=policy");
    expect(rows.map((r) => [r.id, r.group, r.label, r.hint, r.href])).toEqual([
      ["page:pge_1", "In your spaces", "Discount policy", "Sales", "/p/pge_1"],
      ["page:pge_2", "In your spaces", "Pricing policy", "Sales", "/p/pge_2"],
    ]);
    // A page opened lately is listed already (the same id), and one also found by its text goes where its row goes.
    const recent: PaletteCommand = { id: "page:pge_2", group: "Recently opened", label: "Pricing policy", href: "/p/pge_2" };
    const byText: PaletteCommand = { id: "found:pge_1", group: "Found in pages", label: "Discount policy", href: "/p/pge_1" };
    expect(poolRows([recent], [...rows, byText]).map((r) => r.id)).toEqual(["page:pge_2", "page:pge_1"]);
  });

  it("asks nothing until something is typed", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    expect(await pagesSourceFor()("  ", new AbortController().signal)).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("Ctrl K asks Library", () => {
  it("offers to ask once the words could be a question, and asks them as typed", async () => {
    const asked: string[] = [];
    const source = askSourceFor((q) => asked.push(q));
    const signal = new AbortController().signal;
    // One word is a title being typed, not a question.
    expect(await source("pricing", signal)).toEqual([]);
    const [row] = await source("  how do discounts work ", signal);
    expect(row).toMatchObject({ id: "ask:typed", group: "Ask Vulpes", label: "Ask Vulpes: “how do discounts work”" });
    row!.run!();
    expect(asked).toEqual(["how do discounts work"]);
  });
});

/** A search that finds nothing offers the words as a page to write, where New page would make it; nowhere to write, nothing. */
describe("Ctrl K offers to write what it did not find", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("offers one New page row with the typed title, and makes it there", async () => {
    vi.stubGlobal("fetch", answer([]));
    const made: string[] = [];
    const rows = await searchSourceFor(() => false, undefined, () => ({ space: "Sales", make: (t) => made.push(t) }))(" Pricing rules ", new AbortController().signal);
    expect(rows.map((r) => [r.id, r.label, r.hint])).toEqual([["create:titled", "New page “Pricing rules”", "In Sales"]]);
    rows[0]!.run!();
    expect(made).toEqual(["Pricing rules"]);
  });

  it("offers nothing where the person writes nowhere, or where something was found", async () => {
    vi.stubGlobal("fetch", answer([]));
    expect(await searchSourceFor(() => false, undefined, () => null)("pricing", new AbortController().signal)).toEqual([]);
    vi.stubGlobal("fetch", answer([hit("pge_1", "Discount policy")]));
    const rows = await searchSourceFor(() => false, undefined, () => ({ space: "Sales", make: () => {} }))("pricing", new AbortController().signal);
    expect(rows.some((r) => r.id === "create:titled")).toBe(false);
  });
});
