import { beforeAll, describe, expect, it } from "vitest";
import { db, page } from "@/lib/links/test-fixtures";
import { backlinks, related } from "@/lib/links/queries";
import type { Viewer } from "@/lib/spaces/access";
import { seedFilePage, seedOrg, seedPerson, seedSpace } from "@/lib/test/shell-factories";
import { search, searchPages } from "./query";

/**
 * A reader never learns the title, path or existence of a page they cannot read through search, its count,
 * backlinks, `related`, unresolved links, the `[[` picker or change impact. Everything the private space
 * holds is marked so a leak shows. The open space holds a PDF marked a rendition of the private page: its
 * reader finds the PDF, never that page.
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
let summaryPdf: string;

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
  secretPage = await page(owner, secret.id, SECRET, `# ${SECRET}\n\nThe ${WORD} terms set the [[${open.slug}:Budget]], and staff keep their [[${open.slug}:Holidays]].\n`);
  secretChild = await page(owner, secret.id, `${SECRET}, ${WORD} memo`, `Follows [[${SECRET}]] and the [[${open.slug}:Budget]].\n`);
  // An open page that names the private space's pages: its text is the reader's to read, but whether
  // they exist, what they say and what they link to is not.
  overview = await page(owner, open.id, "Overview", `See [[${secret.slug}:${SECRET}]], [[${secret.slug}:Unwritten board plan]] and [[Holidays]].\n`);
  summaryPdf = await seedFilePage(orgA, open.id, { title: "Deal summary.pdf", text: "The kestrel summary of the deal.", authorId: owner.id, renditionOf: secretPage });
});

/**
 * The private page's title and "Unwritten board plan" are not here: they are in Overview's own text, which
 * these readers may read.
 */
const leaks = (value: unknown) => {
  const s = JSON.stringify(value);
  return s.includes(secretPage) || s.includes(secretChild) || s.includes(WORD) || s.includes(`${SECRET} space`);
};

it("the owner, who reads the private space, sees all of it (the control)", async () => {
  expect((await search(db(), owner, WORD)).total).toBe(2);
  // The PDF folds into the private page it is a rendition of, for someone who reads both.
  expect((await search(db(), owner, "kestrel")).hits.map((h) => [h.id, h.renditions?.map((r) => r.id)])).toEqual([[secretPage, [summaryPdf]]]);
  expect((await backlinks(db(), owner, budget))!.map((b) => b.from.id).sort()).toEqual([secretChild, secretPage].sort());
  expect((await related(db(), owner, overview, { depth: 2 }))!.pages.map((p) => p.id)).toContain(budget);
  expect((await searchPages(db(), owner, "Apex")).map((p) => p.id)).toContain(secretPage);
});

describe.each([0, 1, 2])("nothing of a space they cannot read reaches %#", (i) => {
  const who = () => outsiders[i]![1];
  const sameOrg = () => i < 2;

  it("through search results, their snippets or their count", async () => {
    for (const q of [WORD, SECRET, "Apex Rigging", "terms", "memo"]) {
      const r = await search(db(), who(), q);
      expect(leaks(r), q).toBe(false);
      expect(r.total, q).toBe(r.hits.length);
      expect(r.notSearchable).toEqual([]);
    }
    // A rendition of the private page is found as itself, never folded into the page they cannot read.
    const kestrel = await search(db(), who(), "kestrel");
    expect(leaks(kestrel)).toBe(false);
    expect(kestrel.hits.map((h) => [h.id, h.renditions])).toEqual(sameOrg() ? [[summaryPdf, undefined]] : []);
    // Overview names the private page in its own text, so it is found by the title; the private page is not.
    const byTitle = await search(db(), who(), SECRET);
    expect(byTitle.hits.map((h) => h.id)).toEqual(sameOrg() ? [overview] : []);
    expect((await search(db(), who(), WORD, { spaceId: secret.id })).total).toBe(0);
    expect((await search(db(), who(), "budget", { branchId: secretPage })).total).toBe(0);
  });

  it("through backlinks", async () => {
    for (const p of [budget, holidays]) {
      const links = await backlinks(db(), who(), p);
      expect(leaks(links)).toBe(false);
      if (!sameOrg()) expect(links).toBeNull();
    }
    if (sameOrg()) expect((await backlinks(db(), who(), holidays))!.map((b) => b.from.id)).toEqual([overview]);
    for (const p of [secretPage, secretChild]) {
      expect(await backlinks(db(), who(), p)).toBeNull();
    }
  });

  it("through related, one step or two, and never through a page they cannot read", async () => {
    for (const depth of [1, 2] as const) {
      const r = await related(db(), who(), overview, { depth });
      expect(leaks(r)).toBe(false);
      // Budget is two steps from Overview only through the private page: not reached.
      if (sameOrg()) expect(r!.pages.map((p) => p.id)).toEqual([holidays]);
      else expect(r).toBeNull();
    }
    for (const p of [secretPage, secretChild]) expect(await related(db(), who(), p, { depth: 2 })).toBeNull();
  });

  it("through the [[ picker", async () => {
    for (const q of ["Apex", WORD, "", "Budget"]) {
      const offered = await searchPages(db(), who(), q, { fromSpaceId: secret.id });
      expect(leaks(offered), q).toBe(false);
      if (!sameOrg()) expect(offered, q).toEqual([]);
    }
  });
});

it("another organisation learns nothing of the first, not even its open pages", async () => {
  const foreign = outsiders[2]![1];
  for (const q of ["budget", "holidays", "overview", "handbook"]) expect((await search(db(), foreign, q)).total, q).toBe(0);
  expect(await searchPages(db(), foreign, "")).toEqual([]);
  for (const p of [budget, holidays, overview]) {
    expect(await backlinks(db(), foreign, p)).toBeNull();
    expect(await related(db(), foreign, p)).toBeNull();
  }
});
