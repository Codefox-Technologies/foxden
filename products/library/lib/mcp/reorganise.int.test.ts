import { createHash } from "node:crypto";
import { and, asc, desc, eq, inArray, isNull } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getDb } from "@/lib/db/client";
import { links, pages, proposals, shares, spaces, spaceTypes, versions } from "@/lib/db/schema";
import { settleNotices } from "@/lib/comments/test-jobs";
import { newId } from "@/lib/ids";
import { movePage } from "@/lib/pages/write";
import { seedOrg, seedPerson, seedSpace, type Org } from "@/lib/test/shell-factories";
import { writePage } from "@/lib/write/write";
import { call, ctxOf, key, type Caller } from "./test-calls";

/**
 * Release 3's reorganising over MCP (lib/mcp/reorganise.ts): `move_page` renames, moves and trashes a page in one
 * call with the screen's own rules, and `merge_pages` folds one page into another in one call, leaving no stub, every
 * link to it landing on the page it went into, and one session that a revert undoes whole.
 */

let org: Org;
let owner: Caller;
let agent: Caller;
let wiki: { id: string; slug: string };
let review: { id: string; slug: string };
let reading: { id: string; slug: string };
let archive: { id: string; slug: string };

afterAll(() => settleNotices([org.id]));

let order = 0;
/** A doc with its versions written through the write path, as a person's import writes them. */
async function doc(spaceId: string, title: string, texts: string[], opts: { parentId?: string; key?: string } = {}) {
  const id = newId("pge");
  await getDb().insert(pages).values({ id, organisationId: org.id, spaceId, parentId: opts.parentId ?? null, sortKey: `a${String(order++).padStart(4, "0")}`, kind: "doc", title, key: opts.key ?? null });
  let base: number | null = null;
  for (const markdown of texts) {
    const r = await writePage({ actor: { id: owner.id, kind: "person" }, organisationId: org.id, pageId: id, baseVersion: base, markdown, channel: "import", idempotencyKey: newId("job") });
    if (!r.ok) throw new Error(r.message);
    base = r.version;
  }
  return id;
}

const row = async (id: string) => (await getDb().select().from(pages).where(eq(pages.id, id)))[0]!;
const latest = async (id: string) => (await getDb().select().from(versions).where(eq(versions.pageId, id)).orderBy(desc(versions.number)).limit(1))[0]!;
const linksFrom = async (ids: string[]) => getDb().select({ from: links.fromPageId, to: links.toPageId, target: links.target }).from(links).where(inArray(links.fromPageId, ids));

beforeAll(async () => {
  org = await seedOrg();
  owner = await seedPerson(org, { name: "Olive Owner" });
  agent = { ...(await seedPerson(org, { kind: "agent", name: "Wiki agent" })), kind: "agent" };
  wiki = await seedSpace(org, { name: "Handbook", visibility: "org", members: [[owner.id, "manage"], [agent.id, "edit"]] });
  review = await seedSpace(org, { name: "Board papers", members: [[owner.id, "manage"], [agent.id, "edit"]] });
  reading = await seedSpace(org, { name: "Policies", members: [[owner.id, "manage"], [agent.id, "read"]] });
  archive = await seedSpace(org, { name: "Archive", members: [[owner.id, "manage"], [agent.id, "edit"]] });
  // Team spaces' type lets AI suggest (as 0049 reads every type of an install made before it), so AI writes land only
  // where a space's managers switched on "AI edits save at once": the Handbook and the Archive, not the Board papers.
  await getDb().update(spaceTypes).set({ agents: "suggest" }).where(and(eq(spaceTypes.organisationId, org.id), eq(spaceTypes.legacyKind, "team")));
  await getDb().update(spaces).set({ aiWritesDirectly: true }).where(inArray(spaces.id, [wiki.id, archive.id]));
});

describe("move_page: a rename", () => {
  it("renames a page with ten backlinks in one call, and every link still resolves to it", async () => {
    const onboarding = await doc(wiki.id, "Onboarding", ["# Onboarding\n\n## Week one\n\nSet up the workspace."]);
    const linking: string[] = [];
    for (let i = 0; i < 10; i++) {
      const how = i === 0 ? "[[Onboarding|the first week]]" : i === 1 ? "[[Onboarding#Week one]]" : "[[Onboarding]]";
      linking.push(await doc(wiki.id, `Team page ${i}`, [`# Team page ${i}\n\nNew starters read ${how}.`]));
    }
    // A page where the agent's saves are proposals keeps its words, and resolves through the alias.
    const elsewhere = await doc(review.id, "Board pack", [`See [[${wiki.slug}:Onboarding]].`]);

    const ctx = ctxOf(agent);
    const k = key();
    const renamed = await call(ctx, "move_page", { page_id: onboarding, title: "New starter guide", idempotency_key: k });
    expect(renamed.isError).toBeFalsy();
    expect(renamed.data).toMatchObject({ page_id: onboarding, title: "New starter guide", outcome: "changed", done: ["renamed"], renamed_from: "Onboarding", links_rewritten: 10, session_id: ctx.sessionId });

    expect((await row(onboarding)).aliases).toEqual(["Onboarding"]);
    const all = await linksFrom([...linking, elsewhere]);
    expect(all).toHaveLength(11);
    expect(all.every((l) => l.to === onboarding)).toBe(true);
    // Rewritten as the AI's own versions, in its session, keeping the words and the anchor each link had.
    const texts = await Promise.all(linking.map(latest));
    expect(texts.every((v) => v.channel === "mcp" && v.mcpSessionId === ctx.sessionId)).toBe(true);
    expect(texts[0]!.markdown).toContain("[[New starter guide|the first week]]");
    expect(texts[1]!.markdown).toContain("[[New starter guide#Week one]]");
    expect((await latest(elsewhere)).markdown).toBe(`See [[${wiki.slug}:Onboarding]].`);

    // A retry with the same key answers the first call's answer and applies nothing again.
    const before = (await getDb().select({ id: versions.id }).from(versions).where(inArray(versions.pageId, linking))).length;
    const again = await call(ctx, "move_page", { page_id: onboarding, title: "New starter guide", idempotency_key: k });
    expect(again.data).toMatchObject({ replayed: true, links_rewritten: 10 });
    expect((await getDb().select({ id: versions.id }).from(versions).where(inArray(versions.pageId, linking))).length).toBe(before);
    expect((await call(ctx, "move_page", { page_id: onboarding, title: "Something else", idempotency_key: k })).data.error).toBe("idempotency-key-reused");
  });
});

describe("move_page: a move within the space", () => {
  it("moves a page under another and back to the top level; a retry never undoes a person's later move", async () => {
    const product = await doc(wiki.id, "Product overview", ["# Product overview"]);
    const pricing = await doc(wiki.id, "Pricing", ["# Pricing"]);
    const child = await doc(wiki.id, "Pricing detail", ["# Detail"], { parentId: pricing });
    const ctx = ctxOf(agent);
    const k = key();
    const moved = await call(ctx, "move_page", { page_id: pricing, parent_id: product, idempotency_key: k });
    expect(moved.data).toMatchObject({ outcome: "changed", done: ["moved"], parent_id: product });
    expect((await row(pricing)).parentId).toBe(product);
    expect((await row(child)).parentId).toBe(pricing);

    await movePage(getDb(), owner as never, pricing, { parentId: null });
    expect((await call(ctx, "move_page", { page_id: pricing, parent_id: product, idempotency_key: k })).data.replayed).toBe(true);
    expect((await row(pricing)).parentId).toBeNull();

    expect((await call(ctx, "move_page", { page_id: pricing, parent_id: null, idempotency_key: key() })).data).toMatchObject({ outcome: "unchanged" });
    expect((await call(ctx, "move_page", { page_id: pricing, parent_id: child, idempotency_key: key() })).data).toMatchObject({ error: "invalid-argument", message: "A page cannot move inside itself." });
    expect((await call(ctx, "move_page", { page_id: pricing, parent_id: newId("pge"), idempotency_key: key() })).data.error).toBe("not-found");
    expect((await call(ctx, "move_page", { page_id: pricing, idempotency_key: key() })).data.error).toBe("invalid-argument");
  });

  it("is refused where AI only proposes, saying a person does it there, and forbidden where it only reads", async () => {
    const paper = await doc(review.id, "Agenda", ["# Agenda"]);
    const policy = await doc(reading.id, "Leave policy", ["# Leave"]);
    const proposing = await call(ctxOf(agent), "move_page", { page_id: paper, title: "Agenda, November", idempotency_key: key() });
    expect(proposing.data).toMatchObject({ error: "proposals-only" });
    expect(proposing.data.message).toMatch(/cannot be one/);
    expect(proposing.data.message).toMatch(/AI edits save at once/);
    expect((await call(ctxOf(agent), "move_page", { page_id: policy, trash: true, idempotency_key: key() })).data.error).toBe("forbidden");
    expect((await row(paper)).title).toBe("Agenda");
  });

  it("is forbidden where the space's type lets AI only read, naming the managers, whatever the agent's right or the space's switch", async () => {
    const records = await seedSpace(org, { kind: "company", name: "Records", visibility: "org", members: [[owner.id, "manage"], [agent.id, "edit"]] });
    await getDb().update(spaces).set({ aiWritesDirectly: true }).where(eq(spaces.id, records.id));
    await getDb().update(spaceTypes).set({ agents: "read" }).where(and(eq(spaceTypes.organisationId, org.id), eq(spaceTypes.legacyKind, "company")));
    const a = await doc(records.id, "Register", ["# Register"]);
    const b = await doc(records.id, "Register, old", ["# Old"]);
    const moved = await call(ctxOf(agent), "move_page", { page_id: a, title: "Register, 2026", idempotency_key: key() });
    expect(moved.data).toMatchObject({ error: "forbidden", who: { role: "admins" } });
    expect(moved.data.message).toMatch(/AI only reads/);
    const merged = await call(ctxOf(agent), "merge_pages", { page_id: b, into_page_id: a, base_version: 1, into_base_version: 1, idempotency_key: key() });
    expect(merged.data).toMatchObject({ error: "forbidden", who: { role: "admins" } });
    expect((await row(a)).title).toBe("Register");
    expect((await row(b)).trashedAt).toBeNull();
  });
});

describe("move_page: to another space", () => {
  it("takes the latest version only, revokes its shares and leaves its key behind, as the screen does; with_history keeps every version", async () => {
    const deck = await doc(wiki.id, "Old deck", ["one", "two", "three"], { key: "deck" });
    const under = await doc(wiki.id, "Old deck notes", ["notes", "more notes"], { parentId: deck });
    const target = await doc(archive.id, "Decks", ["# Decks"]);
    await getDb().insert(shares).values({ id: newId("shr"), organisationId: org.id, pageId: deck, createdBy: owner.id, kind: "link", versionId: null, followsLatest: true, tokenHash: createHash("sha256").update(newId("shr")).digest("hex") });

    const moved = await call(ctxOf(agent), "move_page", { page_id: deck, space: archive.slug, parent_id: target, idempotency_key: key() });
    expect(moved.isError).toBeFalsy();
    expect(moved.data).toMatchObject({ done: ["moved to another space", "moved"], space: { id: archive.id }, parent_id: target, moved_pages: 2, versions_dropped: 3, shares_revoked: 1, keys_dropped: ["deck"] });
    expect(await row(deck)).toMatchObject({ spaceId: archive.id, parentId: target, key: null });
    expect((await row(under)).spaceId).toBe(archive.id);
    expect((await getDb().select({ n: versions.number }).from(versions).where(eq(versions.pageId, deck))).map((v) => v.n)).toEqual([3]);
    expect((await getDb().select({ revokedAt: shares.revokedAt }).from(shares).where(eq(shares.pageId, deck)))[0]!.revokedAt).not.toBeNull();

    const kept = await doc(wiki.id, "Kept deck", ["one", "two"]);
    expect((await call(ctxOf(agent), "move_page", { page_id: kept, space: archive.id, with_history: true, idempotency_key: key() })).data).toMatchObject({ versions_dropped: 0 });
    expect((await getDb().select({ n: versions.number }).from(versions).where(eq(versions.pageId, kept))).length).toBe(2);
  });

  it("needs the right to write at both ends", async () => {
    const page = await doc(wiki.id, "Going nowhere", ["text"]);
    expect((await call(ctxOf(agent), "move_page", { page_id: page, space: review.slug, idempotency_key: key() })).data.error).toBe("proposals-only");
    expect((await call(ctxOf(agent), "move_page", { page_id: page, space: reading.slug, idempotency_key: key() })).data.error).toBe("forbidden");
    expect((await row(page)).spaceId).toBe(wiki.id);
  });
});

describe("move_page: the trash", () => {
  it("puts a page in the trash and brings it back, saying which key it came back without", async () => {
    const notes = await doc(wiki.id, "Meeting notes", ["notes"], { key: "notes" });
    const ctx = ctxOf(agent);
    expect((await call(ctx, "move_page", { page_id: notes, trash: true, idempotency_key: key() })).data).toMatchObject({ done: ["trashed"], trashed: true });
    expect((await row(notes)).trashedAt).not.toBeNull();
    expect((await call(ctx, "move_page", { page_id: notes, title: "Renamed", idempotency_key: key() })).data.error).toBe("in-trash");
    const taker = await doc(wiki.id, "New notes", ["new"], { key: "notes" });
    const back = await call(ctx, "move_page", { page_id: notes, trash: false, idempotency_key: key() });
    expect(back.data).toMatchObject({ done: ["restored"], trashed: false, keys_left_off: [{ page_id: notes, key: "notes" }] });
    expect((await row(notes)).key).toBeNull();
    expect((await row(taker)).key).toBe("notes");
    expect((await call(ctx, "move_page", { page_id: notes, trash: true, title: "x", idempotency_key: key() })).data.error).toBe("invalid-argument");
  });
});

describe("move_page and merge_pages in the changes feed", () => {
  it("records an MCP rename, move, trash and merge as the caller's, over MCP, in its session: a person's own Claude included", async () => {
    const ctx = ctxOf(owner);
    const cursor = (await call(ctx, "changes")).data.cursor as string;
    const parent = await doc(wiki.id, "Guides", ["# Guides"]);
    const page = await doc(wiki.id, "Draft guide", ["# Draft"]);
    await call(ctx, "move_page", { page_id: page, title: "Starter guide", idempotency_key: key() });
    await call(ctx, "move_page", { page_id: page, parent_id: parent, idempotency_key: key() });
    await call(ctx, "move_page", { page_id: page, trash: true, idempotency_key: key() });
    await call(ctx, "move_page", { page_id: page, trash: false, idempotency_key: key() });
    const w = await mergeWorld();
    await call(ctx, "merge_pages", await mergeArgs(w));

    const { data } = await call(ctx, "changes", { cursor, session: ctx.sessionId });
    const of = (id: string) => data.changes.filter((c: any) => c.page_id === id).map((c: any) => [c.change, c.how, c.session_id]);
    expect(of(page)).toEqual(["renamed", "moved", "trashed", "restored"].map((change) => [change, "mcp", ctx.sessionId]));
    expect(of(w.into)).toEqual([["edited", "mcp", ctx.sessionId]]);
    expect(of(w.faq)).toEqual([["trashed", "mcp", ctx.sessionId]]);
    expect(of(w.under)).toEqual([["moved", "mcp", ctx.sessionId]]);
  });
});

/** A merge's world, a space of its own: the page it goes into, the page merged away with a page under it, and five pages linking to it. */
async function mergeWorld() {
  const space = await seedSpace(org, { name: "Price book", visibility: "org", members: [[owner.id, "manage"], [agent.id, "edit"]] });
  await getDb().update(spaces).set({ aiWritesDirectly: true }).where(eq(spaces.id, space.id));
  const into = await doc(space.id, "Pricing", ["# Pricing\n\nThree plans. Questions: [[Pricing FAQ]].\n\n## Discounts\n\nTen per cent a year."]);
  const faq = await doc(space.id, "Pricing FAQ", ["# Pricing FAQ\n\nWhy three plans? Because.\n\n## Paying yearly\n\nYes, see [[Pricing]]."]);
  const under = await doc(space.id, "Billing questions", ["# Billing"], { parentId: faq });
  const linking = [
    await doc(space.id, "Sales handbook", ["Send them the [[Pricing FAQ]]."]),
    await doc(space.id, "Support", ["Common questions: [[Pricing FAQ|the FAQ]]."]),
    await doc(space.id, "Onboarding call", ["Cover [[Pricing FAQ]] on the call."]),
    await doc(space.id, "Renewals", ["Yearly terms: [[Pricing FAQ#Paying yearly]]."]),
    await doc(space.id, "Website copy", [`Link the [faq page](/p/${faq}) from the footer.`]),
  ];
  return { space, into, faq, under, linking };
}

const mergeArgs = async (w: { into: string; faq: string }, extra: Record<string, unknown> = {}) => ({
  page_id: w.faq,
  into_page_id: w.into,
  base_version: (await latest(w.faq)).number,
  into_base_version: (await latest(w.into)).number,
  idempotency_key: key(),
  ...extra,
});

describe("merge_pages", () => {
  it("merges a page with five backlinks in one call, leaves no stub, and every backlink lands on the page it went into", async () => {
    const w = await mergeWorld();
    const ctx = ctxOf(agent);
    const args = await mergeArgs(w, { heading: "Questions" });
    const merged = await call(ctx, "merge_pages", args);
    expect(merged.isError).toBeFalsy();
    expect(merged.data).toMatchObject({ page_id: w.into, outcome: "version", merged_page_id: w.faq, merged_trashed: true, aliases: ["Pricing FAQ"], heading: "Questions", pages_moved: 1, resolved_by_alias: 0, not_redirected: [], proposed: [], session_id: ctx.sessionId });
    expect(merged.data.links_redirected).toHaveLength(5);

    // The text, under its heading, with its own links to the merged page pointed at the section.
    expect((await latest(w.into)).markdown).toBe(
      "# Pricing\n\nThree plans. Questions: [[Pricing#Questions]].\n\n## Discounts\n\nTen per cent a year.\n\n## Questions\n\nWhy three plans? Because.\n\n### Paying yearly\n\nYes, see [[Pricing]].\n",
    );
    // No stub: the page merged away is in the trash, nothing live in the space says where it went, its page moved.
    expect((await row(w.faq)).trashedAt).not.toBeNull();
    expect((await row(w.under)).parentId).toBe(w.into);
    const live = await getDb().select({ id: pages.id }).from(pages).where(and(eq(pages.spaceId, w.space.id), isNull(pages.trashedAt)));
    for (const p of live) expect((await latest(p.id))?.markdown ?? "").not.toMatch(/Merged into|Moved to/);
    expect((await row(w.into)).aliases).toEqual(["Pricing FAQ"]);

    // Every backlink lands on it, written to say so.
    const after = await linksFrom(w.linking);
    expect(after).toHaveLength(5);
    expect(after.every((l) => l.to === w.into)).toBe(true);
    expect(after.map((l) => l.target).sort()).toEqual([`/p/${w.into}`, "Pricing#Paying yearly", "Pricing#Questions", "Pricing#Questions", "Pricing#Questions"].sort());
    expect((await latest(w.linking[1]!)).markdown).toContain("[[Pricing#Questions|the FAQ]]");

    // A link written later to the old title resolves to it too.
    const later = await doc(w.space.id, "Later page", ["See [[Pricing FAQ]]."]);
    expect((await linksFrom([later]))[0]!.to).toBe(w.into);

    expect((await call(ctx, "merge_pages", args)).data).toMatchObject({ replayed: true, page_id: w.into });
  });

  it("is one AI session: reverting it brings the page back with its page under it, and every link and text as it was", async () => {
    const w = await mergeWorld();
    const before = new Map(await Promise.all([w.into, ...w.linking].map(async (id) => [id, (await latest(id)).markdown] as const)));
    const ctx = ctxOf(agent);
    expect((await call(ctx, "merge_pages", await mergeArgs(w))).isError).toBeFalsy();

    const dry = await call(ctx, "revert_ai_session", { session_id: ctx.sessionId, dry_run: true, idempotency_key: key() });
    expect(dry.data.pages.find((p: any) => p.page_id === w.faq)).toMatchObject({ outcome: "reverted" });
    const reverted = await call(ctx, "revert_ai_session", { session_id: ctx.sessionId, idempotency_key: key() });
    expect(reverted.isError).toBeFalsy();
    expect(reverted.data.pages).toHaveLength(7);
    expect(reverted.data.pages.every((p: any) => p.outcome === "reverted")).toBe(true);

    expect(await row(w.faq)).toMatchObject({ trashedAt: null, title: "Pricing FAQ" });
    expect((await row(w.under)).parentId).toBe(w.faq);
    expect((await row(w.into)).aliases).toEqual([]);
    for (const [id, text] of before) expect((await latest(id)).markdown).toBe(text);
    expect((await linksFrom(w.linking)).every((l) => l.to === w.faq)).toBe(true);
    expect((await linksFrom([w.into])).find((l) => l.target === "Pricing FAQ")?.to).toBe(w.faq);
  });

  it("is refused where AI only proposes, across spaces, and on a stale version, saying what to do", async () => {
    const a = await doc(review.id, "Minutes", ["# Minutes"]);
    const b = await doc(review.id, "Minutes, draft", ["# Draft"]);
    const proposing = await call(ctxOf(agent), "merge_pages", await mergeArgs({ into: a, faq: b }));
    expect(proposing.data.error).toBe("proposals-only");
    expect(proposing.data.message).toMatch(/Propose the merged text with save_page/);

    const here = await doc(wiki.id, "Here", ["# Here"]);
    const across = await call(ctxOf(agent), "merge_pages", await mergeArgs({ into: here, faq: b }));
    expect(across.data).toMatchObject({ error: "other-space" });
    expect(across.data.message).toMatch(/move_page with space/);

    const w = await mergeWorld();
    const stale = await call(ctxOf(agent), "merge_pages", { ...(await mergeArgs(w)), base_version: 9 });
    expect(stale.data).toMatchObject({ error: "stale-base", current_version: 1, into_current_version: 1 });
    expect((await row(w.faq)).trashedAt).toBeNull();
  });

  it("files a proposal for a link by address where the agent's saves are proposals, and leaves a title link there to the alias", async () => {
    const w = await mergeWorld();
    const byAddress = await doc(review.id, "Board note", [`The [faq](/p/${w.faq}) answers it.`]);
    const byTitle = await doc(review.id, "Board summary", [`See [[${w.space.slug}:Pricing FAQ]].`]);
    const merged = await call(ctxOf(agent), "merge_pages", await mergeArgs(w));
    expect(merged.data).toMatchObject({ resolved_by_alias: 1, proposed: [{ page_id: byAddress, title: "Board note" }] });
    const [open] = await getDb().select({ markdown: proposals.markdown }).from(proposals).where(and(eq(proposals.pageId, byAddress), eq(proposals.status, "open"))).orderBy(asc(proposals.createdAt));
    expect(open!.markdown).toContain(`/p/${w.into}`);
    expect((await linksFrom([byTitle]))[0]!.to).toBe(w.into);
    expect((await latest(byTitle)).markdown).toBe(`See [[${w.space.slug}:Pricing FAQ]].`);
  });
});
