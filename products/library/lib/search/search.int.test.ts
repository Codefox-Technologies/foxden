import { createHash } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Tx } from "@/lib/db/client";
import { blobs, pageSearch, pages, versions } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { db, page, save } from "@/lib/links/test-fixtures";
import { createPage, trashPage } from "@/lib/pages/write";
import { seedOrg, seedPerson, seedSpace } from "@/lib/test/shell-factories";
import { indexFileVersion } from "./index";
import { queryParts, search, SEARCH_LIMIT, searchPages, snippetParts } from "./query";

async function world() {
  const org = await seedOrg();
  const ada = await seedPerson(org, { role: "admin", name: "Ada" });
  const team = await seedSpace(org, { name: "Sales", visibility: "org", members: [[ada.id, "manage"]] });
  return { org, ada, team };
}

const titles = (r: { hits: Array<{ title: string }> }) => r.hits.map((h) => h.title);

describe("queryParts", () => {
  it("matches the last word typed as a prefix, unless it is quoted, excluded or one letter", () => {
    expect(queryParts("refund pol")).toEqual({ words: "refund ", prefix: "pol" });
    expect(queryParts("pricing")).toEqual({ words: "", prefix: "pricing" });
    expect(queryParts('"refund pol')).toEqual({ words: '"refund pol', prefix: null });
    expect(queryParts("refund -policy")).toEqual({ words: "refund -policy", prefix: null });
    expect(queryParts("plan a")).toEqual({ words: "plan a", prefix: null });
  });

  it("turns ts_headline's marks into runs", () => {
    expect(snippetParts("a \u0001hit\u0002 b")).toEqual([{ text: "a ", hit: false }, { text: "hit", hit: true }, { text: " b", hit: false }]);
  });
});

describe("search (§13.1)", () => {
  it("finds a page by its body text the moment the save commits, with a snippet marking the hit", async () => {
    const { ada, team } = await world();
    const id = await page(ada, team.id, "Policies", "# Refunds\n\nCustomers may ask for a reimbursement within thirty days.\n");
    const r = await search(db(), ada, "reimbursement");
    expect(r.total).toBe(1);
    expect(r.hits[0]).toMatchObject({ id, title: "Policies", titleMatch: false, space: { id: team.id, slug: team.slug, name: "Sales" } });
    expect(r.hits[0]!.snippet.find((p) => p.hit)?.text).toBe("reimbursement");
    // The text it had before is gone from the index once a new version replaces it.
    await save(ada, id, "Nothing about money.\n");
    expect((await search(db(), ada, "reimbursement")).total).toBe(0);
  });

  it("puts title matches first, then the best ranked text", async () => {
    const { ada, team } = await world();
    await page(ada, team.id, "Meeting notes", "Onboarding onboarding onboarding, onboarding everywhere.\n");
    await page(ada, team.id, "Onboarding", "A short page.\n");
    await page(ada, team.id, "Handbook", "## Onboarding\n\nThe first week.\n");
    await page(ada, team.id, "Misc", "Once, onboarding.\n");
    expect(titles(await search(db(), ada, "onboarding"))).toEqual(["Onboarding", "Handbook", "Meeting notes", "Misc"]);
  });

  it("finds by an alias, a tag and a prefix, with stemming", async () => {
    const { ada, team } = await world();
    const { renamePage } = await import("@/lib/pages/write");
    const id = await page(ada, team.id, "Price book", "---\ntags: [commercial]\n---\n\nWe priced every item.\n");
    await renamePage(db(), ada, id, "Rate card");
    for (const q of ["price book", "commercial", "rate ca", "prices"]) expect(titles(await search(db(), ada, q)), q).toEqual(["Rate card"]);
  });

  it("filters by space, branch, kind, author, tag and date", async () => {
    const { org, ada, team } = await world();
    const bea = await seedPerson(org, { name: "Bea" });
    const legal = await seedSpace(org, { name: "Legal", visibility: "org", members: [[ada.id, "manage"], [bea.id, "edit"]] });
    const parent = await page(ada, team.id, "Playbook", "Zephyr method.\n");
    const child = await page(ada, team.id, "Discovery", "Zephyr questions.\n", parent);
    const grandchild = await page(ada, team.id, "Scripts", "---\ntags: [calls]\n---\n\nZephyr openers.\n", child);
    const elsewhere = await page(bea, legal.id, "Contract", "Zephyr clause.\n");

    const all = await search(db(), ada, "zephyr");
    expect(all.total).toBe(4);
    expect(titles(await search(db(), ada, "zephyr", { spaceId: legal.id }))).toEqual(["Contract"]);
    expect(titles(await search(db(), ada, "zephyr", { branchId: child })).sort()).toEqual(["Discovery", "Scripts"]);
    expect(titles(await search(db(), ada, "zephyr", { authorId: bea.id }))).toEqual(["Contract"]);
    expect(titles(await search(db(), ada, "zephyr", { tag: "#Calls" }))).toEqual(["Scripts"]);
    expect((await search(db(), ada, "zephyr", { kind: "file" })).total).toBe(0);
    expect((await search(db(), ada, "zephyr", { kind: "doc" })).total).toBe(4);

    await db().execute(sql`UPDATE page_search SET changed_at = now() - interval '40 days' WHERE page_id = ${elsewhere}`);
    const month = new Date(Date.now() - 30 * 86_400_000);
    expect(titles(await search(db(), ada, "zephyr", { changedBefore: month }))).toEqual(["Contract"]);
    expect((await search(db(), ada, "zephyr", { changedAfter: month })).total).toBe(3);
    expect(grandchild).toBeTruthy();
  });

  it("leaves out trashed pages, and caps what it shows while counting everything", async () => {
    const { ada, team } = await world();
    const gone = await page(ada, team.id, "Quokka facts", "Quokka.\n");
    await trashPage(db(), ada, gone);
    expect((await search(db(), ada, "quokka")).total).toBe(0);
    for (let i = 0; i < 4; i++) await page(ada, team.id, `Wombat ${i}`);
    const r = await search(db(), ada, "wombat", {}, { limit: 2 });
    expect(r.total).toBe(4);
    expect(r.hits).toHaveLength(2);
  });

  it("shows more than the first fifty when the search page asks for the next fifty (round 3)", async () => {
    const { ada, team } = await world();
    for (let i = 0; i < SEARCH_LIMIT + 5; i++) await page(ada, team.id, `Numbat ${i}`);
    expect((await search(db(), ada, "numbat")).hits).toHaveLength(SEARCH_LIMIT);
    const more = await search(db(), ada, "numbat", {}, { limit: SEARCH_LIMIT * 2 });
    expect(more.total).toBe(SEARCH_LIMIT + 5);
    expect(more.hits).toHaveLength(SEARCH_LIMIT + 5);
    expect(new Set(more.hits.map((h) => h.id)).size).toBe(SEARCH_LIMIT + 5);
  });

  it("finds a page by title before any version is indexed", async () => {
    const { ada, team } = await world();
    await createPage(db(), ada, { spaceId: team.id, title: "Xylophone inventory" });
    expect(titles(await search(db(), ada, "xylophone"))).toEqual(["Xylophone inventory"]);
    expect(await search(db(), ada, "   ")).toEqual({ total: 0, hits: [], notSearchable: [] });
  });
});

describe("file text (the seam with the files work)", () => {
  /** Writes `file_texts` rows as the extractor does, inside a transaction that is rolled back. */
  async function withFileTexts(run: (tx: Tx) => Promise<void>) {
    await db()
      .transaction(async (tx) => {
        await run(tx);
        throw new RolledBack();
      })
      .catch((e) => {
        if (!(e instanceof RolledBack)) throw e;
      });
  }
  class RolledBack extends Error {}
  const NO_TEXT_LAYER = "no text layer (a scanned image; there is no OCR yet)";

  async function fileVersion(tx: Tx, org: string, pageId: string, number: number, authorId: string) {
    const hash = createHash("sha256").update(`${pageId}:${number}`).digest("hex");
    await tx.insert(blobs).values({ hash, size: 10, contentType: "application/pdf" }).onConflictDoNothing();
    const id = newId("ver");
    await tx.insert(versions).values({ id, organisationId: org, pageId, number, blobHash: hash, authorIds: [authorId], channel: "import" });
    return id;
  }

  it("indexes a scanned file's text, lists a not-scanned one under not searchable when its title matches, and only ever the latest version", async () => {
    const { org, ada, team } = await world();
    await withFileTexts(async (tx) => {
      const scannedPage = newId("pge");
      const scannedPdf = newId("pge");
      await tx.insert(pages).values([
        { id: scannedPage, organisationId: org.id, spaceId: team.id, sortKey: "a1", kind: "file", title: "Master services agreement.pdf" },
        { id: scannedPdf, organisationId: org.id, spaceId: team.id, sortKey: "a2", kind: "file", title: "Signed agreement scan.pdf" },
      ]);
      const v1 = await fileVersion(tx, org.id, scannedPage, 1, ada.id);
      await indexFileVersion(tx, { organisationId: org.id, versionId: v1 }); // made, not yet read
      expect((await search(tx, ada, "indemnity")).total).toBe(0);
      await tx.execute(sql`INSERT INTO file_texts (organisation_id, version_id, status, reason, text, extracted_at) VALUES (${org.id}, ${v1}, 'scanned', NULL, 'The supplier shall provide indemnity.', now())`);
      await indexFileVersion(tx, { organisationId: org.id, versionId: v1 });
      expect(titles(await search(tx, ada, "indemnity"))).toEqual(["Master services agreement.pdf"]);

      // A newer upload replaces it; the older extraction finishing late changes nothing.
      const v2 = await fileVersion(tx, org.id, scannedPage, 2, ada.id);
      await indexFileVersion(tx, { organisationId: org.id, versionId: v2 });
      await indexFileVersion(tx, { organisationId: org.id, versionId: v1 });
      expect((await search(tx, ada, "indemnity")).total).toBe(0);

      const s1 = await fileVersion(tx, org.id, scannedPdf, 1, ada.id);
      await tx.execute(sql`INSERT INTO file_texts (organisation_id, version_id, status, reason, text, extracted_at) VALUES (${org.id}, ${s1}, 'not-scanned', 'no-text-layer', NULL, now())`);
      await indexFileVersion(tx, { organisationId: org.id, versionId: s1 });
      const r = await search(tx, ada, "agreement");
      expect(titles(r)).toEqual(["Master services agreement.pdf"]);
      expect(r.notSearchable.map((n) => ({ title: n.title, reason: n.reason }))).toEqual([{ title: "Signed agreement scan.pdf", reason: NO_TEXT_LAYER }]);
      expect(r.total).toBe(1);
      const [row] = await tx.select({ unsearchable: pageSearch.unsearchable, body: pageSearch.body }).from(pageSearch).where(eq(pageSearch.pageId, scannedPdf));
      expect(row).toEqual({ unsearchable: NO_TEXT_LAYER, body: "" });
    });
  });
});

describe("the [[ picker", () => {
  it("offers readable pages by title or alias, the link's own space first, with the target to write", async () => {
    const { org, ada, team } = await world();
    const legal = await seedSpace(org, { name: "Legal", visibility: "org", members: [[ada.id, "manage"]] });
    await page(ada, legal.id, "Pricing appendix");
    await page(ada, team.id, "Old pricing");
    await page(ada, team.id, "Pricing");
    await page(ada, team.id, "Issue #42 pricing");
    const offered = await searchPages(db(), ada, "PRICING", { fromSpaceId: team.id });
    expect(offered.map((o) => o.target)).toEqual(["Pricing", "Old pricing", `${legal.slug}:Pricing appendix`]);
    expect(offered[0]).toMatchObject({ title: "Pricing", space: { id: team.id } });
    expect((await searchPages(db(), ada, "100%", {})).length).toBe(0);
  });
});
