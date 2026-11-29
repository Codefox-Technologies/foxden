import { and, eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { pages, versions } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { getPage } from "@/lib/pages/queries";
import { renamePage, restorePage, trashPage } from "@/lib/pages/write";
import { setSpaceVisibility } from "@/lib/spaces/write";
import { seedOrg, seedPerson, seedSpace } from "@/lib/test/shell-factories";
import { withPageLock } from "@/lib/doc/log";
import { purgeDocText } from "@/lib/write/purge";
import { insertVersion } from "@/lib/write/versions";
import { backlinks, changeImpact, related, RELATED_MAX_PAGES, unresolvedLinks } from "./queries";
import { rewriteLinksTo } from "./rename";
import { LINKS_LOCK } from "./write";
import { db, linkRows, page, save, searchRow } from "./test-fixtures";

async function world() {
  const org = await seedOrg();
  const ada = await seedPerson(org, { role: "admin" });
  const team = await seedSpace(org, { name: "Sales", visibility: "org", members: [[ada.id, "manage"]] });
  return { org, ada, team };
}

describe("the index (§7.3)", () => {
  it("resolves a link by title or alias in its own space, any case, and keeps an unresolved one by its title", async () => {
    const { org, ada, team } = await world();
    const other = await seedSpace(org, { name: "Legal", visibility: "org", members: [[ada.id, "manage"]] });
    const prices = await page(ada, team.id, "Price book");
    const nda = await page(ada, other.id, "Mutual NDA");
    await renamePage(db(), ada, prices, "Price book 2026-10");
    const from = await page(
      ada,
      team.id,
      "Proposal",
      `See [[price BOOK]], [[Price book 2026-10#Discounts]], [[${other.slug}:Mutual NDA]], [the NDA](/p/${nda}), [[fennec:Apex Rigging]] and [[Not written]].\n`,
    );
    const rows = await linkRows(from);
    expect(rows.map(({ toPageId, targetSpaceId, targetTitle, targetAnchor }) => ({ toPageId, targetSpaceId, targetTitle, targetAnchor }))).toEqual([
      { toPageId: prices, targetSpaceId: team.id, targetTitle: "price BOOK", targetAnchor: null },
      { toPageId: prices, targetSpaceId: team.id, targetTitle: "Price book 2026-10", targetAnchor: "Discounts" },
      { toPageId: nda, targetSpaceId: other.id, targetTitle: "Mutual NDA", targetAnchor: null },
      { toPageId: nda, targetSpaceId: other.id, targetTitle: null, targetAnchor: null },
      { toPageId: null, targetSpaceId: null, targetTitle: "Apex Rigging", targetAnchor: null },
      { toPageId: null, targetSpaceId: team.id, targetTitle: "Not written", targetAnchor: null },
    ]);
    expect(rows.every((r) => r.fromVersion === 2)).toBe(true);
  });

  it("resolves a title a doc and its same-titled PDF share to the doc, however much older the PDF is (H8)", async () => {
    const { org, ada, team } = await world();
    const pdf = newId("pge");
    await db().insert(pages).values({ id: pdf, organisationId: org.id, spaceId: team.id, sortKey: "a0", kind: "file", title: "Why Codefox", createdAt: new Date("2026-01-01T00:00:00Z") });
    const doc = await page(ada, team.id, "Why Codefox", "Why we exist.\n");
    // Before it is marked, the older page answers to the title, as any two pages sharing one do.
    expect((await linkRows(await page(ada, team.id, "Pitch notes", "See [[Why Codefox]].\n")))[0]).toMatchObject({ toPageId: pdf });
    await db().update(pages).set({ renditionOf: doc }).where(eq(pages.id, pdf));
    expect((await linkRows(await page(ada, team.id, "Call prep", "Lead with [[why codefox]].\n")))[0]).toMatchObject({ toPageId: doc });
  });

  it("never resolves a title in another space unless the link names it", async () => {
    const { org, ada, team } = await world();
    const other = await seedSpace(org, { visibility: "org", members: [[ada.id, "manage"]] });
    await page(ada, other.id, "Roadmap");
    const from = await page(ada, team.id, "Notes", "See [[Roadmap]].\n");
    expect((await linkRows(from))[0]).toMatchObject({ toPageId: null, targetSpaceId: team.id });
  });

  it("keeps only the latest version's links", async () => {
    const { ada, team } = await world();
    const a = await page(ada, team.id, "A");
    const b = await page(ada, team.id, "B");
    const from = await page(ada, team.id, "From", "[[A]] and [[B]].\n");
    expect((await linkRows(from)).map((r) => r.toPageId)).toEqual([a, b]);
    await save(ada, from, "Only [[B]] now.\n");
    expect((await linkRows(from)).map((r) => r.toPageId)).toEqual([b]);
    expect(await backlinks(db(), ada, a)).toEqual([]);
  });

  it("lets a page made, renamed into or restored with a title claim the links waiting for it", async () => {
    const { ada, team } = await world();
    const from = await page(ada, team.id, "From", "[[Pricing]] and [[Terms]] and [[Glossary]].\n");
    expect((await linkRows(from)).map((r) => r.toPageId)).toEqual([null, null, null]);

    const pricing = await page(ada, team.id, "pricing"); // made, any case
    const draft = await page(ada, team.id, "Draft");
    await renamePage(db(), ada, draft, "Terms"); // renamed into the title
    const glossary = await page(ada, team.id, "Glossary");
    expect((await linkRows(from)).map((r) => r.toPageId)).toEqual([pricing, draft, glossary]);

    // A page in the trash is not linked to by a new version; restored, it claims its links again.
    await trashPage(db(), ada, glossary);
    await save(ada, from, "[[Pricing]] and [[Terms]] and [[Glossary]] again.\n");
    expect((await linkRows(from))[2]!.toPageId).toBeNull();
    await restorePage(db(), ada, glossary);
    expect((await linkRows(from))[2]!.toPageId).toBe(glossary);
  });

  it("resolves a link written while its page is being made, whichever commits first", async () => {
    const { org, ada, team } = await world();
    /** Resolves once another connection is waiting on an advisory lock: the links lock. */
    const someoneWaits = async () => {
      for (let i = 0; i < 200; i++) {
        const rows = (await db().execute(
          sql`SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND classid::bigint = ${LINKS_LOCK} AND objid = hashtext(${team.id})::oid AND NOT granted`,
        )) as unknown as unknown[];
        if (rows.length) return;
        await new Promise((r) => setTimeout(r, 25));
      }
      throw new Error("nobody waited on the links lock");
    };
    const gate = () => {
      let open!: () => void;
      return { wait: new Promise<void>((r) => (open = r)), open: () => open() };
    };

    // The version first: it holds the links lock while the page is made, so the page claims the link.
    const from = await page(ada, team.id, "From");
    const g1 = gate();
    const writing = withPageLock(db(), from, async (tx) => {
      await insertVersion(tx, { organisationId: org.id, pageId: from, markdown: "[[Made meanwhile]]\n", authorIds: [ada.id], channel: "import" });
      await g1.wait;
    });
    await new Promise((r) => setTimeout(r, 100));
    const making = page(ada, team.id, "Made meanwhile");
    await someoneWaits();
    g1.open();
    await writing;
    const made = await making;
    expect((await linkRows(from))[0]!.toPageId).toBe(made);

    // The page first: the version waits for it, and then finds it.
    const g2 = gate();
    const id = newId("pge");
    const creating = db().transaction(async (tx) => {
      await tx.insert(pages).values({ id, organisationId: org.id, spaceId: team.id, sortKey: "z0", kind: "doc", title: "Made first" });
      await g2.wait;
    });
    await new Promise((r) => setTimeout(r, 100));
    const saving = save(ada, from, "[[Made first]]\n");
    await someoneWaits();
    g2.open();
    await creating;
    await saving;
    expect((await linkRows(from))[0]!.toPageId).toBe(id);
  });

  it("is written in the version's transaction: a rolled back write leaves no index change", async () => {
    const { org, ada, team } = await world();
    const target = await page(ada, team.id, "Target");
    const from = await page(ada, team.id, "From", "Plain words only.\n");
    const before = await searchRow(org.id, from);
    await expect(
      withPageLock(db(), from, async (tx) => {
        await insertVersion(tx, { organisationId: org.id, pageId: from, markdown: "Now [[Target]] and zebra.\n", authorIds: [ada.id], channel: "import" });
        // Inside the transaction the index already holds it...
        expect((await backlinks(tx, ada, target))!.length).toBe(1);
        throw new Error("roll back");
      }),
    ).rejects.toThrow("roll back");
    // ...and after the rollback, nothing of it.
    expect(await linkRows(from)).toEqual([]);
    expect(await backlinks(db(), ada, target)).toEqual([]);
    expect(await searchRow(org.id, from)).toEqual(before);
  });

  it("takes purged text out of link contexts and search text", async () => {
    const { org, ada, team } = await world();
    await page(ada, team.id, "Vault");
    const secret = "sk_live_51HxQwErTyUiOp";
    const from = await page(ada, team.id, "Keys", `The key ${secret} opens [[Vault]].\n`);
    expect((await linkRows(from))[0]!.context).toContain(secret);
    const [v] = await db().select({ number: versions.number }).from(versions).where(and(eq(versions.pageId, from), eq(versions.number, 2)));
    expect(await purgeDocText({ actorId: ada.id, organisationId: org.id, pageId: from, text: secret, versions: [v!.number], reason: "leaked key" })).toMatchObject({ ok: true });
    expect((await linkRows(from))[0]!.context).not.toContain(secret);
    expect(JSON.stringify(await searchRow(org.id, from))).not.toContain(secret);
  });
});

describe("backlinks and change impact (§7.3, §7.4)", () => {
  it("lists every link to a page with its sentence and heading, typed links first, never a self-link or a trashed page's", async () => {
    const { ada, team } = await world();
    const book = await page(ada, team.id, "Price book");
    const a = await page(ada, team.id, "Apex proposal", "# Pricing\n\nWe quote from [[Price book]] as agreed. Then more.\n");
    const b = await page(ada, team.id, "Pricing", "---\nsupersedes: [[Price book]]\n---\n\nText.\n");
    const gone = await page(ada, team.id, "Old notes", "[[Price book]]\n");
    await trashPage(db(), ada, gone);
    await save(ada, book, "I link to [[Price book]] myself.\n");

    const links = await backlinks(db(), ada, book);
    expect(links!.map(({ from, type, context, heading }) => ({ from: from.id, type, context, heading }))).toEqual([
      { from: b, type: "supersedes", context: "supersedes: [[Price book]]", heading: null },
      { from: a, type: null, context: "We quote from Price book as agreed.", heading: "Pricing" },
    ]);
    expect(links![0]!.from).toMatchObject({ title: "Pricing", kind: "doc", space: { id: team.id, slug: team.slug, name: "Sales" } });
  });

  it("groups change impact by linking page, saying which the viewer can edit", async () => {
    const { org, ada, team } = await world();
    const bea = await seedPerson(org);
    const readOnly = await seedSpace(org, { visibility: "org", members: [[ada.id, "manage"]] });
    const book = await page(ada, team.id, "Price book");
    const a = await page(ada, team.id, "A", "[[Price book]] here. And [[Price book#Terms]] there.\n");
    const b = await page(ada, readOnly.id, "B", `[[${team.slug}:Price book]]\n`);
    const impact = await changeImpact(db(), bea, book);
    expect(impact!.page.id).toBe(book);
    expect(impact!.linkedFrom.map((p) => ({ id: p.page.id, canEdit: p.canEdit, links: p.links.length }))).toEqual([
      { id: a, canEdit: false, links: 2 },
      { id: b, canEdit: false, links: 1 },
    ]);
    expect((await changeImpact(db(), ada, book))!.linkedFrom.map((p) => p.canEdit)).toEqual([true, true]);
  });
});

describe("related (§7.4)", () => {
  it("walks links and backlinks one step, then two, typed where typed, with each link's context", async () => {
    const { ada, team } = await world();
    const root = await page(ada, team.id, "Proposal");
    const deal = await page(ada, team.id, "Deal", "This deal follows [[Proposal]].\n");
    const call = await page(ada, team.id, "Call");
    const notes = await page(ada, team.id, "Notes", "Taken on [[Call]].\n");
    await save(ada, root, "---\ndecided-in: [[Call]]\n---\n\nSee [[Deal]].\n");

    const one = await related(db(), ada, root, { depth: 1 });
    expect(one!.pages.map((p) => [p.title, p.depth]).sort()).toEqual([["Call", 1], ["Deal", 1]]);
    expect(one!.edges.map((e) => ({ from: e.from, to: e.to, type: e.type })).sort((x, y) => x.to.localeCompare(y.to) || x.from.localeCompare(y.from))).toEqual(
      [
        { from: root, to: call, type: "decided-in" },
        { from: root, to: deal, type: null },
        { from: deal, to: root, type: null },
      ].sort((x, y) => x.to.localeCompare(y.to) || x.from.localeCompare(y.from)),
    );
    expect(one!.edges.find((e) => e.from === deal)!.context).toBe("This deal follows Proposal.");

    const two = await related(db(), ada, root, { depth: 2 });
    expect(two!.pages.find((p) => p.id === notes)).toMatchObject({ depth: 2, title: "Notes" });
    expect(two!.edges.some((e) => e.from === notes && e.to === call)).toBe(true);
    expect(two!.truncated).toBe(false);
  });

  it("stops at the limit, keeping the nearest and best connected, and says it did", async () => {
    const { ada, team } = await world();
    const hub = await page(ada, team.id, "Hub");
    const spokes: string[] = [];
    for (let i = 0; i < 5; i++) spokes.push(await page(ada, team.id, `Spoke ${i}`));
    const far = await page(ada, team.id, "Far");
    await save(ada, spokes[0]!, "[[Far]]\n");
    // Spoke 4 is linked twice, so it is kept first.
    await save(ada, hub, "[[Spoke 0]] [[Spoke 1]] [[Spoke 2]] [[Spoke 3]] [[Spoke 4]] [[Spoke 4]]\n");
    const r = await related(db(), ada, hub, { depth: 2, limit: 3 });
    expect(r!.pages.map((p) => p.title)).toEqual(["Spoke 4", "Spoke 0", "Spoke 1"]);
    expect(r!.truncated).toBe(true);
    expect(r!.pages.some((p) => p.id === far)).toBe(false);
    const all = await related(db(), ada, hub, { depth: 2, limit: 10_000 });
    expect(all!.pages).toHaveLength(6);
    expect(RELATED_MAX_PAGES).toBe(200);
  });
});

describe("unresolved links (§7.3)", () => {
  it("lists what a space's pages link to that does not exist, or is in the trash, with who links to it", async () => {
    const { org, ada, team } = await world();
    const bea = await seedPerson(org);
    const binned = await page(ada, team.id, "Binned");
    const a = await page(ada, team.id, "A", "We need a [[Refund policy]]. And [[Binned]].\n");
    await page(ada, team.id, "B", "Write the [[refund policy]] soon.\n");
    await page(ada, team.id, "C", "[[fennec:Apex Rigging]] is a deal, not a page.\n");
    await trashPage(db(), ada, binned);

    const list = await unresolvedLinks(db(), ada, team.id);
    expect(list!.map((u) => ({ title: u.title, space: u.space.id, canCreate: u.canCreate, from: u.from.map((f) => f.page.title) }))).toEqual([
      { title: "Binned", space: team.id, canCreate: true, from: ["A"] },
      { title: "Refund policy", space: team.id, canCreate: true, from: ["A", "B"] },
    ]);
    expect(list![1]!.from[0]).toMatchObject({ page: { id: a }, context: "We need a Refund policy." });
    expect((await unresolvedLinks(db(), bea, team.id))!.every((u) => !u.canCreate)).toBe(true);

    // Made, it is no longer unresolved.
    await page(ada, team.id, "Refund policy");
    expect((await unresolvedLinks(db(), ada, team.id))!.map((u) => u.title)).toEqual(["Binned"]);
  });
});

describe("renames (§7.3)", () => {
  it("rewrites links in the pages the renamer can edit, as rename versions, and leaves the alias for the rest", async () => {
    const { org, ada, team } = await world();
    const bea = await seedPerson(org);
    // Bea edits Sales and only reads Archive; both are open to the organisation.
    const archive = await seedSpace(org, { name: "Archive", visibility: "org", members: [[ada.id, "manage"]] });
    const { setMemberRight } = await import("@/lib/spaces/write");
    await setMemberRight(db(), ada, team.id, bea.id, "edit");
    const book = await page(ada, team.id, "Price book");
    const mine = await page(ada, team.id, "Proposal", "---\nsupersedes: [[Price book]]\n---\n\nQuote from [[price book#Terms|the terms]] and [[Other]].\n");
    const theirs = await page(ada, archive.id, "Old proposal", `Quoted from [[${team.slug}:Price book]].\n`);

    await renamePage(db(), bea, book, "Price book 2026-10");
    expect(await rewriteLinksTo(db(), bea, book)).toEqual({ rewritten: 1 });

    const [v] = await db().select().from(versions).where(eq(versions.pageId, mine)).orderBy(sql`${versions.number} DESC`).limit(1);
    expect(v).toMatchObject({ channel: "rename", authorIds: [bea.id], note: "Links now say “Price book 2026-10”: the page was renamed." });
    expect(v!.markdown).toBe("---\nsupersedes: [[Price book 2026-10]]\n---\n\nQuote from [[Price book 2026-10#Terms|the terms]] and [[Other]].\n");
    // The page Bea can only read still says the old title, and still resolves through the alias.
    const [old] = await db().select({ markdown: versions.markdown }).from(versions).where(eq(versions.pageId, theirs)).orderBy(sql`${versions.number} DESC`).limit(1);
    expect(old!.markdown).toContain(`[[${team.slug}:Price book]]`);
    expect((await linkRows(theirs))[0]!.toPageId).toBe(book);
    const [renamed] = await db().select({ aliases: pages.aliases }).from(pages).where(eq(pages.id, book));
    expect(renamed!.aliases).toEqual(["Price book"]);
    // A page saved later with the old title still resolves through the alias.
    await save(ada, theirs, `Still [[${team.slug}:price book]].\n`);
    expect((await linkRows(theirs))[0]!.toPageId).toBe(book);
    // Ada, who edits Archive too, rewrites the rest.
    expect(await rewriteLinksTo(db(), ada, book)).toEqual({ rewritten: 1 });
  });

  it("never rewrites a link where the page's readers cannot all open the renamed page", async () => {
    const { org, ada, team } = await world();
    const secret = await seedSpace(org, { name: "Board", visibility: "private", members: [[ada.id, "manage"]] });
    const plan = await page(ada, secret.id, "Plan");
    const open = await page(ada, team.id, "Open notes", `[[${secret.slug}:Plan]] and nothing else.\n`);
    const inside = await page(ada, secret.id, "Board notes", "[[Plan]]\n");
    await renamePage(db(), ada, plan, "Plan B");
    expect(await rewriteLinksTo(db(), ada, plan)).toEqual({ rewritten: 1 });
    expect((await linkRows(inside))[0]!.targetTitle).toBe("Plan B");
    expect((await linkRows(open))[0]).toMatchObject({ targetTitle: "Plan", toPageId: plan });
    // Opened to the organisation, it is rewritten everywhere Ada can edit.
    await setSpaceVisibility(db(), ada, secret.id, "org");
    await renamePage(db(), ada, plan, "Plan C");
    expect(await rewriteLinksTo(db(), ada, plan)).toEqual({ rewritten: 2 });
    expect((await linkRows(open))[0]!.targetTitle).toBe("Plan C");
    expect((await getPage(db(), ada, plan))!.title).toBe("Plan C");
  });
});
