import { beforeAll, describe, expect, it } from "vitest";
import { db, page } from "@/lib/links/test-fixtures";
import type { Viewer } from "@/lib/spaces/access";
import { seedOrg, seedPerson, seedSpace } from "@/lib/test/shell-factories";
import { linksAnswer, prepareMentions } from "@/lib/mcp/link-feedback";
import { ctxOf } from "@/lib/mcp/test-calls";
import { localGraph, wholeGraph } from "./query";
import { graphMap, pathBetween } from "./walk";

/**
 * The permission rule (§7.5, §17) for the graph: a node, an edge, a label, a count or a cluster never
 * reveals a page the reader cannot open. The screens draw only what `wholeGraph` and `localGraph`
 * send (their clusters, labels and counts are computed in the browser from that payload), so holding
 * the payloads holds the drawing; `pathBetween` and `graphMap` are what MCP's `path_between` and
 * `space_map` answer. The same three readers as the search leak test try (lib/search/leak.int.test.ts).
 *
 * The private space holds two pages, one linking to the other and both linking into the open space;
 * an open page links into the private space. The open space's Budget and Holidays are joined only
 * through the private page, so a path between them, or a two-step neighbourhood, must not be found.
 */

const SECRET = "Acquisition of Apex Rigging";
const WORD = "zanzibar";

let owner: Viewer;
let outsiders: Array<[string, Viewer]>;
let open: { id: string; slug: string };
let secret: { id: string; slug: string };
let secretPage: string;
let secretChild: string;
let overview: string;
let budget: string;
let holidays: string;

beforeAll(async () => {
  const orgA = await seedOrg();
  owner = await seedPerson(orgA);
  const member = await seedPerson(orgA);
  const admin = await seedPerson(orgA, { role: "admin" });
  const foreignAdmin = await seedPerson(await seedOrg(), { role: "admin" });
  outsiders = [["a member without a row", member], ["the organisation's admin", admin], ["another organisation's admin", foreignAdmin]];

  open = await seedSpace(orgA, { name: "Handbook", visibility: "org", members: [[owner.id, "manage"], [member.id, "edit"], [admin.id, "edit"]] });
  secret = await seedSpace(orgA, { name: `${SECRET} space`, visibility: "private", members: [[owner.id, "manage"]] });
  budget = await page(owner, open.id, "Budget", "The yearly budget.\n");
  holidays = await page(owner, open.id, "Holidays", "Time off.\n");
  secretPage = await page(owner, secret.id, SECRET, `---\nfunds: [[${open.slug}:Budget]]\n---\n\nThe ${WORD} terms, and staff keep their [[${open.slug}:Holidays]].\n`);
  secretChild = await page(owner, secret.id, `${SECRET}, ${WORD} memo`, `Follows [[${SECRET}]] and the [[${open.slug}:Budget]].\n`, secretPage);
  overview = await page(owner, open.id, "Overview", `See [[${secret.slug}:${SECRET}]] and [[Holidays]].\n`);
});

/** Anything of the private space's own: its pages' ids, the word only its text holds, its name, its typed link's name. */
const leaks = (value: unknown) => {
  const s = JSON.stringify(value);
  return s.includes(secretPage) || s.includes(secretChild) || s.includes(WORD) || s.includes(`${SECRET} space`) || s.includes(secret.id) || s.includes('"funds"');
};

it("the owner, who reads the private space, sees all of it (the control)", async () => {
  const g = await wholeGraph(db(), owner);
  expect(g.nodes.id).toEqual(expect.arrayContaining([secretPage, secretChild, budget, holidays, overview]));
  expect(g.types).toEqual(["funds"]);
  expect(leaks(g)).toBe(true);
  expect((await pathBetween(db(), owner, budget, holidays))).toMatchObject({ found: true, pages: [{ id: budget }, { id: secretPage }, { id: holidays }] });
  expect((await graphMap(db(), owner, {}))!.pages).toBe(5);
  expect((await localGraph(db(), owner, budget, { depth: 2 }))!.nodes.map((n) => n.id)).toEqual(expect.arrayContaining([secretPage, holidays]));
});

describe.each([0, 1, 2])("nothing of a space they cannot read reaches %#", (i) => {
  const who = () => outsiders[i]![1];
  const sameOrg = () => i < 2;

  it("through the whole graph: its nodes, edges, types, tags, authors, spaces and counts", async () => {
    const g = await wholeGraph(db(), who());
    expect(leaks(g)).toBe(false);
    if (sameOrg()) {
      expect(new Set(g.nodes.id)).toEqual(new Set([budget, holidays, overview]));
      // Overview's link into the private space is no edge, and Holidays has one backlink, not two.
      const ids = g.nodes.id;
      expect(g.edges.from.map((f, k) => [ids[f], ids[g.edges.to[k]!]])).toEqual([[overview, holidays]]);
      expect(g.types).toEqual([]);
      expect(g.spaces.map((s) => s.id)).toEqual([open.id]);
    } else expect(g.nodes.id).toEqual([]);
    // Asking for the private space by itself is asking for nothing.
    expect(leaks(await wholeGraph(db(), who(), { spaceId: secret.id }))).toBe(false);
    expect((await wholeGraph(db(), who(), { spaceId: secret.id })).nodes.id).toEqual([]);
  });

  it("through a page's local graph, one step or two, and never through a page they cannot read", async () => {
    for (const depth of [1, 2] as const) {
      for (const p of [budget, holidays, overview]) {
        const local = await localGraph(db(), who(), p, { depth });
        expect(leaks(local), `${p} ${depth}`).toBe(false);
        if (!sameOrg()) expect(local).toBeNull();
      }
      // Budget reaches Holidays only through the private page: not at all.
      if (sameOrg()) expect((await localGraph(db(), who(), budget, { depth }))!.nodes.map((n) => n.id)).toEqual([budget]);
      // A neighbour's count of links counts only links they can see.
      if (sameOrg()) expect((await localGraph(db(), who(), overview, { depth }))!.nodes.find((n) => n.id === holidays)!.degree).toBe(1);
    }
    for (const p of [secretPage, secretChild]) expect(await localGraph(db(), who(), p, { depth: 2 })).toBeNull();
  });

  it("through path_between: never a chain through a page they cannot read, and a private end is a missing one", async () => {
    const r = await pathBetween(db(), who(), budget, holidays);
    expect(leaks(r)).toBe(false);
    if (sameOrg()) expect(r).toEqual({ found: false, reason: "not-connected", steps: expect.any(Number) });
    else expect(r).toBeNull();
    for (const p of [secretPage, secretChild]) {
      expect(await pathBetween(db(), who(), p, holidays)).toBeNull();
      expect(await pathBetween(db(), who(), overview, p)).toBeNull();
    }
  });

  it("through the map of a space, a branch or everything: hubs, unlinked pages, parts, links and types", async () => {
    const all = await graphMap(db(), who(), {});
    expect(leaks(all)).toBe(false);
    if (sameOrg()) {
      expect(all!.pages).toBe(3);
      // Budget is linked only from the private space: here, nothing links to it.
      expect(all!.unlinked.pages.map((p) => p.id)).toContain(budget);
      expect(all!.links).toEqual({ inside: 1, outward: 0, inward: 0 });
      expect(all!.parts.map((p) => p.id)).toEqual([open.id]);
      expect(all!.types).toEqual([]);
    } else expect(all!.pages).toBe(0);
    const space = await graphMap(db(), who(), { spaceId: open.id });
    expect(leaks(space)).toBe(false);
    if (!sameOrg()) expect(space).toBeNull();
    expect(await graphMap(db(), who(), { spaceId: secret.id })).toBeNull();
    expect(await graphMap(db(), who(), { underId: secretPage })).toBeNull();
  });

  it("through a write's links (H18): what it links, what names no page yet, and the known pages it names", async () => {
    // The writer names the private page in plain words and links it twice (by title in its space, and by address); the
    // open Budget is named once. Only Budget may come back, and only to a reader in the organisation.
    const markdown = `We read ${SECRET} today.\n\nThe Budget moves to spring.\n\nSee [[${secret.slug}:${SECRET}]] and [memo](/p/${secretChild}).\n`;
    const ctx = ctxOf(who());
    for (const mode of ["suggest", "link"] as const) {
      const prepared = await prepareMentions(ctx, { spaceId: open.id, pageId: null, title: "Draft", markdown, before: null }, mode);
      const answer = await linksAnswer(ctx, prepared, { pageId: null, flagged: false });
      expect(leaks({ prepared: prepared.linked, answer }), mode).toBe(false);
      expect(answer.unresolved).toEqual([]);
      const named = mode === "suggest" ? (answer.unlinked_mentions as Array<{ page_id: string }>) : prepared.linked.map((m) => ({ page_id: m.target.id }));
      expect(named.map((m) => m.page_id)).toEqual(sameOrg() ? [budget] : []);
      // What it links: nothing it was sent (both links lead into the private space); Budget once link_mentions linked it.
      expect((answer.made as Array<{ page_id: string }>).map((m) => m.page_id)).toEqual(mode === "link" && sameOrg() ? [budget] : []);
    }
  });
});

it("a write's links name the private pages to the owner, who reads them (the control)", async () => {
  const markdown = `See [[${secret.slug}:${SECRET}]] and [memo](/p/${secretChild}).\n`;
  const ctx = ctxOf(owner);
  const answer = await linksAnswer(ctx, await prepareMentions(ctx, { spaceId: open.id, pageId: null, title: "Draft", markdown, before: null }, "suggest"), { pageId: null, flagged: false });
  expect((answer.made as Array<{ page_id: string }>).map((m) => m.page_id)).toEqual([secretPage, secretChild]);
});
