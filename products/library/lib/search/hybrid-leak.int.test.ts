import { beforeAll, describe, expect, it } from "vitest";
import { db, page, save } from "@/lib/links/test-fixtures";
import type { Viewer } from "@/lib/spaces/access";
import { fakeEmbedder } from "@/lib/test/fake-embeddings";
import { seedFilePage, seedOrg, seedPerson, seedSpace, type Org } from "@/lib/test/shell-factories";
import { embedPending } from "./embed";
import { hybridSearch } from "./hybrid";
import { vectorsReady } from "./hybrid-settings";
import { pagesNearInMeaning } from "./nearest-pages";

/**
 * The permission rule (§7.5, §17) for search by meaning, as lib/search/leak.int.test.ts holds it for keywords: a
 * reader never learns the title, snippet or existence of a page they cannot read, through a hybrid search's results
 * or its count, however near in meaning the page is. The same three readers try: a member with no row in the private
 * space, the organisation's admin, and another organisation's admin. An agent never reaches a credential-flagged
 * version by meaning either: no such version is ever embedded, and the vectors of the version before it go.
 *
 * The private space's page says "automobile" and "lease", which the fake model takes for "car": every search below is
 * for words the private page does not hold, so only meaning could find it.
 *
 * One page per document (H8): the open space holds a PDF marked a rendition of the private page. Found by meaning, it
 * is the PDF itself to a reader who cannot open that page, and folds into the page for one who can.
 */
const vectors = await vectorsReady(db());
const d = describe.skipIf(!vectors);

const SECRET_TITLE = "Northwind acquisition";
const SECRET_WORD = "quinceharbour";

let orgA: Org;
let owner: Viewer;
let outsiders: Array<[string, Viewer]>;
let agent: Viewer;
let secretPage: string;
let rota: string;
let fleetPdf: string;
let carPolicy: string;
const embedder = fakeEmbedder();

const leaks = (value: unknown) => {
  const s = JSON.stringify(value);
  return s.includes(secretPage) || s.includes(SECRET_TITLE) || s.includes(SECRET_WORD);
};

async function drain(org: Org) {
  for (let i = 0; i < 10; i++) if ((await embedPending(db(), embedder, { organisationId: org.id })).embedded === 0) break;
}

beforeAll(async () => {
  if (!vectors) return;
  orgA = await seedOrg();
  owner = await seedPerson(orgA);
  const member = await seedPerson(orgA);
  const admin = await seedPerson(orgA, { role: "admin" });
  const otherOrg = await seedOrg();
  const foreignAdmin = await seedPerson(otherOrg, { role: "admin" });
  agent = await seedPerson(orgA, { kind: "agent" });
  outsiders = [["a member without a row", member], ["the organisation's admin", admin], ["another organisation's admin", foreignAdmin]];

  const open = await seedSpace(orgA, { name: "Handbook", visibility: "org", members: [[owner.id, "manage"], [member.id, "edit"], [admin.id, "edit"], [agent.id, "edit"]] });
  const secret = await seedSpace(orgA, { name: "Board", visibility: "private", members: [[owner.id, "manage"]] });
  await page(owner, open.id, "Holidays", "Time off is booked in the calendar.\n");
  secretPage = await page(owner, secret.id, SECRET_TITLE, `# ${SECRET_TITLE}\n\nThe automobile lease book of ${SECRET_WORD} is bought in spring.\n`);
  rota = await page(owner, open.id, "Pool rota", "Who drives the car on Mondays.\n");
  // H18: an open page near the private one in meaning, whose nearest pages a write's answer offers as possibly related.
  carPolicy = await page(owner, open.id, "Car policy", "Every automobile lease is bought in spring, and who drives the car.\n");
  fleetPdf = await seedFilePage(orgA, open.id, { title: "Fleet summary.pdf", text: "Our automobiles, in summary.", authorId: owner.id, renditionOf: secretPage });
  await drain(orgA);
  await drain(otherOrg);
  // The rota's next version holds a credential: never embedded, and its earlier vectors go.
  await save(owner, rota, "Who drives the car on Mondays. The garage key is AKIAIOSFODNN7EXAMPLE.\n");
  await drain(orgA);
});

d("search by meaning", () => {
  it("the owner, who reads the private space, finds its page by meaning alone (the control)", async () => {
    const r = await hybridSearch(db(), owner, "vehicle", {}, { embedder });
    expect(r.mode).toBe("hybrid");
    expect(r.hits.map((h) => [h.id, h.matchedBy])).toContainEqual([secretPage, "meaning"]);
    // The PDF found by meaning is the private page's rendition: one hit, the page, naming it.
    expect(r.hits.map((h) => h.id)).not.toContain(fleetPdf);
    expect(r.hits.find((h) => h.id === secretPage)!.renditions?.map((x) => x.id)).toEqual([fleetPdf]);
  });

  describe.each([0, 1, 2])("never reaches a reader who cannot open the space (%#)", (i) => {
    it("in results, snippets or the count, for any search near it in meaning", async () => {
      for (const q of ["vehicle", "car lease", "automobiles bought", "acquisition"]) {
        const r = await hybridSearch(db(), outsiders[i]![1], q, {}, { embedder, mode: "hybrid" });
        expect(leaks(r), q).toBe(false);
        expect(r.total, q).toBe(r.hits.length);
      }
      // Its rendition, which they read, is found as itself.
      const near = await hybridSearch(db(), outsiders[i]![1], "vehicle", {}, { embedder, mode: "hybrid" });
      expect(near.hits.find((h) => h.id === fleetPdf)?.renditions).toBeUndefined();
      if (i < 2) expect(near.hits.map((h) => h.id)).toContain(fleetPdf);
    });

    it("nor when narrowed to the private space itself", async () => {
      const r = await hybridSearch(db(), outsiders[i]![1], "vehicle", { spaceId: "-" }, { embedder });
      expect(r).toMatchObject({ total: 0, hits: [] });
    });
  });

  it("an agent never finds a credential-flagged version by meaning, and its earlier vectors are gone", async () => {
    for (const who of [agent, owner]) {
      const r = await hybridSearch(db(), who, "vehicle", {}, { embedder, withoutFlagged: who === agent });
      expect(r.hits.filter((h) => h.matchedBy !== "keyword").map((h) => h.id)).not.toContain(rota);
    }
    expect(embedder.calls.flatMap((c) => c.texts).join("\n")).not.toContain("AKIAIOSFODNN7EXAMPLE");
  });
});

/**
 * H18's nearest pages by meaning (lib/search/nearest-pages.ts), what a write's `links.related` offers: the same rights
 * as a search by meaning, so a page the reader cannot open is never a neighbour, a title, a snippet or a count, however
 * near; an agent never reaches a credential-flagged version; and a rendition is never one (its doc is the page).
 */
d("the pages nearest a page in meaning", () => {
  it("the owner, who reads the private space, is offered its page (the control)", async () => {
    const near = await pagesNearInMeaning(db(), owner, carPolicy, { limit: 20, minSimilarity: 0 });
    expect(near!.pages.map((p) => p.id)).toContain(secretPage);
    expect(near!.pages.map((p) => p.id)).not.toContain(fleetPdf);
  });

  describe.each([0, 1, 2])("never offers a reader a page they cannot open (%#)", (i) => {
    it("as a page, a title, a snippet or a count", async () => {
      const near = await pagesNearInMeaning(db(), outsiders[i]![1], carPolicy, { limit: 20, minSimilarity: 0 });
      // Another organisation's admin cannot read the page asked about either: nothing, as for a page that is not there.
      if (i === 2) expect(near?.pages ?? []).toEqual([]);
      expect(leaks(near)).toBe(false);
    });
  });

  it("never offers an agent a credential-flagged version", async () => {
    const near = await pagesNearInMeaning(db(), agent, carPolicy, { limit: 20, minSimilarity: 0, withoutFlagged: true });
    expect(near!.pages.map((p) => p.id)).not.toContain(rota);
    expect(leaks(near)).toBe(false);
  });
});
