import { createHash } from "node:crypto";
import { isUniqueViolation } from "@codefox/shared/http/action.ts";
import { and, asc, desc, eq, inArray, isNotNull, isNull, ne, sql } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit, type Actor } from "@/lib/audit/write";
import type { User } from "@/lib/auth/session";
import { stable } from "@/lib/campaigns/fingerprint";
import type { Db, DbOrTx, Tx } from "@/lib/db/client";
import { pageDomains, pages, pageTests, pageTestVariants, pageVersions, users, type PageTestLetter } from "@/lib/db/schema";
import { placeShowsForms } from "@/lib/forms/ask-pampas";
import { newId } from "@/lib/ids";
import { tellManagers, tellPerson } from "@/lib/notifications/tell";
import { mustAsk, type Via } from "@/lib/outward/hold";
import { pagePublished } from "@/lib/outgoing-events/publishing";
import { weightsAddUp, weightsOf } from "./assignment";
import { checkPage, versionFor, type PageDocument } from "./document";
import { formIdsOf } from "./findings";
import { sameDocument } from "./fingerprint";
import { freshPageIds, pageAddress, type PageRow } from "./pages";
import { blocker, nameOf, nextNumber } from "./publish";
import { forgetServedTests } from "./serve";
import { runningFinding, testCounts } from "./test-results";
import type { TestFinding } from "./test-stats";
import { PAGE_TEST_REFUSE, PAGE_TEST_WORDS } from "./words";

/**
 * A start freezes every variant into a version of the page. Starting, and making a variant the page, are held exactly
 * as a publish is; ending, weights and drafts are never held. The clear leader may become the page by itself: every
 * variant was released by a person when the test started, so nothing goes live that a person did not release. The
 * serving cache (`./serve.ts`) must be forgotten at every change that moves what a visitor gets.
 */

export type PageTestRow = typeof pageTests.$inferSelect;
export type PageTestVariantRow = typeof pageTestVariants.$inferSelect;

export const TEST_LETTERS: readonly PageTestLetter[] = ["A", "B", "C", "D"];
export const TEST_LIMITS = { variants: 4, name: 120, label: 60, note: 500, sendBack: 300 } as const;

const refused = (v: unknown): v is Refused => typeof v === "object" && v !== null && "error" in v;
const actorOf = (by: User | null): Actor => (by ? { type: "user", id: by.id } : { type: "system" });

export interface PageTestView {
  test: PageTestRow;
  page: Pick<PageRow, "id" | "name" | "slug" | "domainId" | "isHome" | "liveVersionId" | "draft" | "archivedAt">;
  variants: Array<PageTestVariantRow & { document: PageDocument; versionNumber: number | null; weightNow: number }>;
  ask: { action: "start" | "promote"; letter: PageTestLetter | null; askedAt: Date; askedBy: { id: string; name: string; agent: boolean } | null; note: string | null; fingerprint: string } | null;
}

/**
 * Its drafts or frozen versions, weights and where it goes, the page's live version (a release against an older live
 * version is refused), and for a start the switch they saw.
 */
export function testFingerprint(view: Pick<PageTestView, "test" | "page" | "variants">, action: "start" | "promote", letter: PageTestLetter | null = null): string {
  const variants = view.variants.map((v) => ({ letter: v.letter, version: v.versionId, document: action === "start" && !view.test.askedAt ? v.document : null, weight: v.weightNow }));
  return createHash("sha256")
    .update(
      stable({
        test: view.test.id,
        action,
        letter,
        variants: action === "promote" ? variants.filter((v) => v.letter === letter) : variants,
        slug: view.page.slug,
        domain: view.page.domainId,
        home: view.page.isHome,
        live: view.page.liveVersionId,
        auto: action === "start" ? view.test.autoPromote : null,
      }),
    )
    .digest("base64url")
    .slice(0, 22);
}

async function readView(dbx: DbOrTx, where: ReturnType<typeof eq>): Promise<PageTestView | null> {
  const [test] = await dbx.select().from(pageTests).where(where).orderBy(desc(pageTests.createdAt)).limit(1);
  if (!test) return null;
  const [page] = await dbx
    .select({ id: pages.id, name: pages.name, slug: pages.slug, domainId: pages.domainId, isHome: pages.isHome, liveVersionId: pages.liveVersionId, draft: pages.draft, archivedAt: pages.archivedAt })
    .from(pages)
    .where(eq(pages.id, test.pageId));
  const rows = await dbx
    .select({ v: pageTestVariants, frozen: pageVersions.document, number: pageVersions.number })
    .from(pageTestVariants)
    .leftJoin(pageVersions, eq(pageVersions.id, pageTestVariants.versionId))
    .where(eq(pageTestVariants.testId, test.id))
    .orderBy(asc(pageTestVariants.letter));
  const weights = weightsOf(rows.map((r) => r.v));
  const frozen = test.state !== "draft" || (test.askedAt !== null && test.answeredAt === null && test.askedAction === "start");
  const variants = rows.map((r, i) => ({ ...r.v, document: (frozen && r.frozen ? r.frozen : (r.v.draft ?? page!.draft)) as PageDocument, versionNumber: r.number ?? null, weightNow: weights[i]! }));
  let ask: PageTestView["ask"] = null;
  if (test.askedAt && !test.answeredAt) {
    const [asker] = test.askedBy ? await dbx.select({ id: users.id, name: users.name, kind: users.kind }).from(users).where(eq(users.id, test.askedBy)) : [];
    const base = { test, page: page!, variants };
    ask = {
      action: test.askedAction!,
      letter: test.askedLetter,
      askedAt: test.askedAt,
      askedBy: asker ? { id: asker.id, name: asker.name || "Someone", agent: asker.kind === "agent" } : null,
      note: test.askNote,
      fingerprint: testFingerprint(base, test.askedAction!, test.askedLetter),
    };
  }
  return { test, page: page!, variants, ask };
}

export const pageTestView = (dbx: DbOrTx, testId: string) => readView(dbx, eq(pageTests.id, testId));
export const latestPageTest = (dbx: DbOrTx, pageId: string) => readView(dbx, eq(pageTests.pageId, pageId));

async function lockedTest(tx: Tx, testId: string): Promise<{ test: PageTestRow; page: PageRow } | Refused> {
  const [test] = await tx.select().from(pageTests).where(eq(pageTests.id, testId)).limit(1);
  if (!test) return { error: PAGE_TEST_REFUSE.notFound(testId) };
  const [page] = await tx.select().from(pages).where(eq(pages.id, test.pageId)).for("update").limit(1);
  const [fresh] = await tx.select().from(pageTests).where(eq(pageTests.id, testId)).for("update").limit(1);
  if (!page || !fresh) return { error: PAGE_TEST_REFUSE.notFound(testId) };
  return { test: fresh, page };
}

/** Nothing public changes. */
export async function createPageTest(db: Db, by: User, pageId: string, input: { name?: unknown; autoPromote?: unknown } = {}): Promise<Refused | PageTestView> {
  const name = typeof input.name === "string" ? input.name.replace(/\s+/g, " ").trim() : "";
  if (name.length > TEST_LIMITS.name) return { error: PAGE_TEST_REFUSE.nameLong };
  if (input.autoPromote !== undefined && typeof input.autoPromote !== "boolean") return { error: PAGE_TEST_REFUSE.autoWord };
  try {
    const id = await db.transaction(async (tx) => {
      const [page] = await tx.select().from(pages).where(eq(pages.id, pageId)).for("update").limit(1);
      if (!page) return { error: PAGE_TEST_REFUSE.noPage(pageId) };
      if (page.archivedAt) return { error: PAGE_TEST_REFUSE.archived };
      const [open] = await tx.select({ id: pageTests.id }).from(pageTests).where(and(eq(pageTests.pageId, pageId), ne(pageTests.state, "ended"))).limit(1);
      if (open) return { error: PAGE_TEST_REFUSE.openAlready };
      const now = new Date();
      const testId = newId("ptt");
      await tx.insert(pageTests).values({ id: testId, pageId, name, autoPromote: input.autoPromote === false ? false : true, createdBy: by.id, createdAt: now, updatedAt: now });
      await tx.insert(pageTestVariants).values([
        { id: newId("ptv"), testId, letter: "A", createdAt: now, updatedAt: now },
        { id: newId("ptv"), testId, letter: "B", draft: freshPageIds(page.draft), createdAt: now, updatedAt: now },
      ]);
      await writeAudit(tx, { actor: actorOf(by), action: "page.test_created", targetType: "page", targetId: pageId, meta: { test: testId } });
      return testId;
    });
    if (refused(id)) return id;
    return (await pageTestView(db, id))!;
  } catch (err) {
    if (isUniqueViolation(err)) return { error: PAGE_TEST_REFUSE.openAlready };
    throw err;
  }
}

/** Its variants are then what the person will release, so none is added, taken out or changed until it is answered. */
const startAsked = (test: PageTestRow): boolean => test.askedAt !== null && test.answeredAt === null && test.askedAction === "start";

/** A letter as a test names it, or null. */
const letterOf = (raw: unknown): PageTestLetter | null => (typeof raw === "string" && (TEST_LETTERS as readonly string[]).includes(raw.toUpperCase()) ? (raw.toUpperCase() as PageTestLetter) : null);

/**
 * A's draft is the page's own. Drafts change only while the test is a draft; a weight changes alone only on a draft
 * test (a running one's split changes whole, `updatePageTest`).
 */
export async function updatePageTestVariant(db: Db, by: User, testId: string, rawLetter: unknown, input: { document?: unknown; weight?: unknown; label?: unknown }): Promise<Refused | PageTestView> {
  const letter = letterOf(rawLetter);
  if (!letter) return { error: PAGE_TEST_REFUSE.letter };
  const done = await db.transaction(async (tx): Promise<Refused | null> => {
    const found = await lockedTest(tx, testId);
    if (refused(found)) return found;
    const { test, page } = found;
    if (test.state === "ended") return { error: PAGE_TEST_REFUSE.ended };
    if (startAsked(test)) return { error: PAGE_TEST_REFUSE.askWaitsVariants };
    const [variant] = await tx.select().from(pageTestVariants).where(and(eq(pageTestVariants.testId, testId), eq(pageTestVariants.letter, letter))).limit(1);
    const set: Partial<typeof pageTestVariants.$inferInsert> = {};
    if (input.document !== undefined) {
      if (letter === "A") return { error: PAGE_TEST_REFUSE.aIsThePage };
      if (test.state !== "draft") return { error: PAGE_TEST_REFUSE.frozen };
      const { document, problems } = checkPage(input.document);
      if (!document) return { error: problems[0]?.sentence ?? PAGE_TEST_REFUSE.letter };
      set.draft = versionFor(document);
    }
    if (input.label !== undefined) {
      const label = typeof input.label === "string" ? input.label.replace(/\s+/g, " ").trim() : "";
      if (label.length > TEST_LIMITS.label) return { error: PAGE_TEST_REFUSE.labelLong };
      set.label = label;
    }
    if (input.weight !== undefined) {
      if (test.state !== "draft") return { error: PAGE_TEST_REFUSE.weightWhole };
      if (input.weight !== null && (typeof input.weight !== "number" || !Number.isInteger(input.weight) || input.weight < 0 || input.weight > 100)) return { error: PAGE_TEST_REFUSE.weight };
      set.weight = input.weight as number | null;
    }
    const now = new Date();
    if (!variant) {
      if (letter === "A" || letter === "B") return { error: PAGE_TEST_REFUSE.letter };
      if (test.state !== "draft") return { error: PAGE_TEST_REFUSE.frozen };
      const have = await tx.select({ letter: pageTestVariants.letter }).from(pageTestVariants).where(eq(pageTestVariants.testId, testId));
      const before = TEST_LETTERS[TEST_LETTERS.indexOf(letter) - 1]!;
      if (!have.some((h) => h.letter === before)) return { error: PAGE_TEST_REFUSE.inOrder(before) };
      await tx.insert(pageTestVariants).values({ id: newId("ptv"), testId, letter, draft: set.draft ?? freshPageIds(page.draft), label: set.label ?? "", weight: set.weight ?? null, createdAt: now, updatedAt: now });
    } else if (Object.keys(set).length) {
      await tx.update(pageTestVariants).set({ ...set, updatedAt: now }).where(eq(pageTestVariants.id, variant.id));
    } else return null;
    await tx.update(pageTests).set({ updatedAt: now }).where(eq(pageTests.id, testId));
    await writeAudit(tx, { actor: actorOf(by), action: "page.test_changed", targetType: "page", targetId: page.id, meta: { test: testId, variant: letter } });
    return null;
  });
  if (done) return done;
  return (await pageTestView(db, testId))!;
}

export async function removePageTestVariant(db: Db, by: User, testId: string, rawLetter: unknown): Promise<Refused | PageTestView> {
  const letter = letterOf(rawLetter);
  if (!letter || letter === "A" || letter === "B") return { error: PAGE_TEST_REFUSE.keepTwo };
  const done = await db.transaction(async (tx): Promise<Refused | null> => {
    const found = await lockedTest(tx, testId);
    if (refused(found)) return found;
    if (found.test.state !== "draft") return { error: PAGE_TEST_REFUSE.frozen };
    if (startAsked(found.test)) return { error: PAGE_TEST_REFUSE.askWaitsVariants };
    const have = await tx.select({ letter: pageTestVariants.letter }).from(pageTestVariants).where(eq(pageTestVariants.testId, testId));
    if (!have.some((h) => h.letter === letter)) return { error: PAGE_TEST_REFUSE.noVariant(letter) };
    if (have.some((h) => h.letter > letter)) return { error: PAGE_TEST_REFUSE.lastFirst };
    await tx.delete(pageTestVariants).where(and(eq(pageTestVariants.testId, testId), eq(pageTestVariants.letter, letter)));
    await writeAudit(tx, { actor: actorOf(by), action: "page.test_changed", targetType: "page", targetId: found.page.id, meta: { test: testId, variant: letter } });
    return null;
  });
  if (done) return done;
  return (await pageTestView(db, testId))!;
}

/**
 * A split is every variant's weight at once, whole percents that add up to 100; on a running test it applies from the
 * next view. A tool may turn the switch off on a running test, never on.
 */
export async function updatePageTest(db: Db, by: User, testId: string, input: { name?: unknown; autoPromote?: unknown; weights?: unknown }, via: Via): Promise<Refused | PageTestView> {
  const done = await db.transaction(async (tx): Promise<Refused | null> => {
    const found = await lockedTest(tx, testId);
    if (refused(found)) return found;
    const { test, page } = found;
    if (test.state === "ended") return { error: PAGE_TEST_REFUSE.ended };
    const set: Partial<typeof pageTests.$inferInsert> = {};
    if (input.name !== undefined) {
      const name = typeof input.name === "string" ? input.name.replace(/\s+/g, " ").trim() : "";
      if (name.length > TEST_LIMITS.name) return { error: PAGE_TEST_REFUSE.nameLong };
      set.name = name;
    }
    if (input.autoPromote !== undefined) {
      if (typeof input.autoPromote !== "boolean") return { error: PAGE_TEST_REFUSE.autoWord };
      // A person's yes, whatever the test's state: a tool records a no, never a yes.
      if (input.autoPromote && !test.autoPromote && (by.kind === "agent" || via === "tool")) return { error: PAGE_TEST_REFUSE.autoOnByTool };
      set.autoPromote = input.autoPromote;
    }
    if (input.weights !== undefined) {
      if (startAsked(test)) return { error: PAGE_TEST_REFUSE.askWaitsVariants };
      const variants = await tx.select().from(pageTestVariants).where(eq(pageTestVariants.testId, testId)).orderBy(asc(pageTestVariants.letter));
      const given = input.weights && typeof input.weights === "object" && !Array.isArray(input.weights) ? (input.weights as Record<string, unknown>) : null;
      if (!given) return { error: PAGE_TEST_REFUSE.split(variants.map((v) => v.letter)) };
      const weights = variants.map((v) => given[v.letter] ?? given[v.letter.toLowerCase()]);
      if (Object.keys(given).length !== variants.length || !weightsAddUp(weights as number[])) return { error: PAGE_TEST_REFUSE.split(variants.map((v) => v.letter)) };
      for (const [i, v] of variants.entries()) await tx.update(pageTestVariants).set({ weight: weights[i] as number, updatedAt: new Date() }).where(eq(pageTestVariants.id, v.id));
    }
    if (!Object.keys(set).length && input.weights === undefined) return null;
    await tx.update(pageTests).set({ ...set, updatedAt: new Date() }).where(eq(pageTests.id, testId));
    await writeAudit(tx, { actor: actorOf(by), action: "page.test_changed", targetType: "page", targetId: page.id, meta: { test: testId, ...(input.weights !== undefined ? { split: true } : {}), ...(set.autoPromote !== undefined ? { auto: set.autoPromote } : {}) } });
    return null;
  });
  if (done) return done;
  forgetServedTests();
  return (await pageTestView(db, testId))!;
}

/**
 * A's is the live version when the page's draft is what is live, else a new one. Each must be able to go live
 * (`blocker`).
 */
async function freezeVariants(tx: Tx, by: User, page: PageRow, test: PageTestRow, now: Date, asked: boolean): Promise<Refused | null> {
  const variants = await tx.select().from(pageTestVariants).where(eq(pageTestVariants.testId, test.id)).orderBy(asc(pageTestVariants.letter));
  if (variants.length < 2) return { error: PAGE_TEST_REFUSE.keepTwo };
  if (!weightsAddUp(weightsOf(variants))) return { error: PAGE_TEST_REFUSE.split(variants.map((v) => v.letter)) };
  const [live] = page.liveVersionId ? await tx.select().from(pageVersions).where(eq(pageVersions.id, page.liveVersionId)).limit(1) : [];
  for (const v of variants) {
    const doc = (v.draft ?? page.draft) as PageDocument;
    const stops = await blocker(tx, doc, page.domainId);
    if (stops) return { error: PAGE_TEST_REFUSE.variantStops(v.letter, stops) };
  }
  for (const v of variants) {
    const doc = (v.draft ?? page.draft) as PageDocument;
    let versionId: string;
    if (v.letter === "A" && live && sameDocument(live.document, doc) && live.name === page.name) versionId = live.id;
    else {
      const [made] = await tx
        .insert(pageVersions)
        .values({ id: newId("pgv"), pageId: page.id, number: await nextNumber(tx, page.id), document: doc, formIds: formIdsOf(doc), name: page.name, madeBy: by.id, madeAt: now, ...(asked ? {} : { publishedAt: now }) })
        .returning({ id: pageVersions.id });
      versionId = made!.id;
    }
    await tx.update(pageTestVariants).set({ versionId, updatedAt: now }).where(eq(pageTestVariants.id, v.id));
  }
  return null;
}

async function ask(tx: Tx, by: User, page: PageRow, test: PageTestRow, action: "start" | "promote", letter: PageTestLetter | null, note: string, now: Date): Promise<void> {
  await tx
    .update(pageTests)
    .set({ askedAction: action, askedLetter: letter, askedBy: by.id, askedAt: now, askNote: note || null, answer: null, answeredAt: null, answeredBy: null, answerNote: null, updatedAt: now })
    .where(eq(pageTests.id, test.id));
  await writeAudit(tx, { actor: actorOf(by), action: action === "start" ? "page.test_start_asked" : "page.test_promote_asked", targetType: "page", targetId: page.id, meta: { test: test.id, ...(letter ? { variant: letter } : {}) } });
  await tellManagers(tx, { topic: "asks", tone: "warning", title: PAGE_TEST_WORDS.askTitle(await nameOf(tx, by.id), action, letter, page.name), body: PAGE_TEST_WORDS.askBody, href: `/pages/${page.id}#test`, groupKey: `page:${page.id}:test` });
}

async function goLive(tx: Tx, by: User | null, page: PageRow, test: PageTestRow, now: Date): Promise<void> {
  const variants = await tx.select({ versionId: pageTestVariants.versionId }).from(pageTestVariants).where(eq(pageTestVariants.testId, test.id));
  const versionIds = variants.map((v) => v.versionId!).filter(Boolean);
  if (versionIds.length) await tx.update(pageVersions).set({ publishedAt: now }).where(and(inArray(pageVersions.id, versionIds), isNull(pageVersions.publishedAt)));
  await placeShowsForms(tx, page.id);
  await tx.update(pageTests).set({ state: "running", startedAt: now, startedBy: by?.id ?? null, updatedAt: now }).where(eq(pageTests.id, test.id));
  await writeAudit(tx, { actor: actorOf(by), action: "page.test_started", targetType: "page", targetId: page.id, meta: { test: test.id, variants: versionIds.length } });
}

export type TestOutcome = { outcome: "started" | "promoted" | "asked"; view: PageTestView };

export async function startPageTest(db: Db, by: User, testId: string, opts: { via: Via; fingerprint?: unknown; note?: unknown }): Promise<Refused | TestOutcome> {
  const note = typeof opts.note === "string" ? opts.note.trim() : "";
  if (note.length > TEST_LIMITS.note) return { error: PAGE_TEST_REFUSE.noteLong };
  const askIt = await mustAsk(db, by, opts.via);
  const given = typeof opts.fingerprint === "string" ? opts.fingerprint : "";
  const done = await db.transaction(async (tx): Promise<Refused | "started" | "asked"> => {
    const found = await lockedTest(tx, testId);
    if (refused(found)) return found;
    const { test, page } = found;
    if (page.archivedAt) return { error: PAGE_TEST_REFUSE.archived };
    if (test.state !== "draft") return { error: test.state === "running" ? PAGE_TEST_REFUSE.runningAlready : PAGE_TEST_REFUSE.ended };
    if (test.askedAt && !test.answeredAt) return { error: PAGE_TEST_REFUSE.waitsAlready };
    // A test on a page that is not live could never serve: the publish that puts it live ends it.
    if (!page.liveVersionId) return { error: PAGE_TEST_REFUSE.notLive };
    // What the person saw (a tool may pass get_page_test's), against the test as it is now, under the lock.
    if ((opts.via === "screen" || given !== "") && given !== testFingerprint((await pageTestView(tx, testId))!, "start")) return { error: PAGE_TEST_REFUSE.changed };
    const now = new Date();
    const frozen = await freezeVariants(tx, by, page, test, now, askIt);
    if (frozen) return frozen;
    if (askIt) {
      await ask(tx, by, page, test, "start", null, note, now);
      return "asked";
    }
    await goLive(tx, by, page, test, now);
    return "started";
  });
  if (refused(done)) return done;
  forgetServedTests();
  return { outcome: done, view: (await pageTestView(db, testId))! };
}

/** Never held: stopping is open to anyone. */
export async function endPageTest(db: Db, by: User, testId: string): Promise<Refused | PageTestView> {
  const done = await db.transaction(async (tx): Promise<Refused | null> => {
    const found = await lockedTest(tx, testId);
    if (refused(found)) return found;
    const { test, page } = found;
    if (test.state === "ended") return null;
    const now = new Date();
    const open = test.askedAt && !test.answeredAt;
    await tx
      .update(pageTests)
      .set({ state: "ended", endedAt: now, endedBy: by.id, endedHow: "kept", ...(open ? { answer: "closed", answeredAt: now, answeredBy: by.id } : {}), updatedAt: now })
      .where(eq(pageTests.id, testId));
    await writeAudit(tx, { actor: actorOf(by), action: "page.test_ended", targetType: "page", targetId: page.id, meta: { test: testId, was: test.state } });
    return null;
  });
  if (done) return done;
  forgetServedTests();
  return (await pageTestView(db, testId))!;
}

/** Its weight dropped to 0. A stopped variant is never made the page. */
async function stopped(tx: Tx, testId: string, letter: PageTestLetter): Promise<boolean> {
  const all = await tx.select({ letter: pageTestVariants.letter, weight: pageTestVariants.weight }).from(pageTestVariants).where(eq(pageTestVariants.testId, testId)).orderBy(asc(pageTestVariants.letter));
  return weightsOf(all)[all.findIndex((v) => v.letter === letter)] === 0;
}

/**
 * An older test's Undo or Make it the page would change what is live under it, and its job could then make its own A
 * (the old page) the page again.
 */
async function otherOpen(tx: Tx, test: PageTestRow): Promise<boolean> {
  const [other] = await tx.select({ id: pageTests.id }).from(pageTests).where(and(eq(pageTests.pageId, test.pageId), ne(pageTests.id, test.id), ne(pageTests.state, "ended"))).limit(1);
  return other !== undefined;
}

/** The replaced version stays in the page's history. */
async function promote(tx: Tx, by: User | null, page: PageRow, test: PageTestRow, letter: PageTestLetter, how: "promoted" | "auto", now: Date): Promise<Refused | null> {
  if (await otherOpen(tx, test)) return { error: PAGE_TEST_REFUSE.otherOpen };
  const [variant] = await tx.select().from(pageTestVariants).where(and(eq(pageTestVariants.testId, test.id), eq(pageTestVariants.letter, letter))).limit(1);
  if (!variant?.versionId) return { error: PAGE_TEST_REFUSE.noVariant(letter) };
  if (await stopped(tx, test.id, letter)) return { error: PAGE_TEST_REFUSE.stopped(letter) };
  const [version] = await tx.select().from(pageVersions).where(eq(pageVersions.id, variant.versionId)).limit(1);
  const stops = await blocker(tx, version!.document, page.domainId);
  if (stops) return { error: stops };
  // The page's draft follows the new page only when it held nothing of its own; a draft with other changes is left as
  // it is.
  const frozen = await tx
    .select({ document: pageVersions.document })
    .from(pageVersions)
    .where(sql`${pageVersions.id} = ${page.liveVersionId} OR ${pageVersions.id} IN (SELECT version_id FROM page_test_variants WHERE test_id = ${test.id})`);
  const followDraft = frozen.some((f) => sameDocument(f.document, page.draft));
  const [live] = await tx
    .update(pages)
    .set({ liveVersionId: variant.versionId, publishedAt: now, publishedBy: by?.id ?? null, updatedAt: now, ...(followDraft ? { draft: version!.document, draftUpdatedAt: now } : {}) })
    .where(eq(pages.id, page.id))
    .returning();
  await pagePublished(tx, live!, version!, by?.id ?? null, now);
  // A test that ended kept keeps when and by whom it ended; the promotion is its own audit entry.
  await tx
    .update(pageTests)
    .set({ state: "ended", ...(test.state === "ended" ? {} : { endedAt: now, endedBy: by?.id ?? null }), endedHow: how, winnerVariantId: variant.id, replacedVersionId: page.liveVersionId, updatedAt: now })
    .where(eq(pageTests.id, test.id));
  await writeAudit(tx, { actor: actorOf(by), action: how === "auto" ? "page.test_promoted_itself" : "page.test_promoted", targetType: "page", targetId: page.id, meta: { test: test.id, variant: letter, version: version!.number } });
  return null;
}

/**
 * Held like a publish, and refused with the first thing that would stop the version going live. Of a running test, or
 * of one ended without a variant made the page.
 */
export async function promotePageTestVariant(db: Db, by: User, testId: string, rawLetter: unknown, opts: { via: Via; fingerprint?: unknown; note?: unknown }): Promise<Refused | TestOutcome> {
  const letter = letterOf(rawLetter);
  if (!letter) return { error: PAGE_TEST_REFUSE.letter };
  const note = typeof opts.note === "string" ? opts.note.trim() : "";
  if (note.length > TEST_LIMITS.note) return { error: PAGE_TEST_REFUSE.noteLong };
  const askIt = await mustAsk(db, by, opts.via);
  const given = typeof opts.fingerprint === "string" ? opts.fingerprint : "";
  const done = await db.transaction(async (tx): Promise<Refused | "promoted" | "asked"> => {
    const found = await lockedTest(tx, testId);
    if (refused(found)) return found;
    const { test, page } = found;
    if (page.archivedAt) return { error: PAGE_TEST_REFUSE.archived };
    if (test.state === "draft" || test.endedHow === "promoted" || test.endedHow === "auto" || test.endedHow === "published") return { error: PAGE_TEST_REFUSE.notPromotable };
    // Ended before it ever started: none of its versions went live, and none is made the page now.
    if (!test.startedAt) return { error: PAGE_TEST_REFUSE.neverRan };
    if (test.askedAt && !test.answeredAt) return { error: PAGE_TEST_REFUSE.waitsAlready };
    // A tool's ask too: never asked for what could only be refused.
    if (await otherOpen(tx, test)) return { error: PAGE_TEST_REFUSE.otherOpen };
    // What the person saw (it binds the live version it replaces), against the test as it is now, under the lock.
    if ((opts.via === "screen" || given !== "") && given !== testFingerprint((await pageTestView(tx, testId))!, "promote", letter)) return { error: PAGE_TEST_REFUSE.changed };
    const now = new Date();
    if (askIt) {
      const [variant] = await tx.select().from(pageTestVariants).where(and(eq(pageTestVariants.testId, testId), eq(pageTestVariants.letter, letter))).limit(1);
      if (!variant?.versionId) return { error: PAGE_TEST_REFUSE.noVariant(letter) };
      if (await stopped(tx, testId, letter)) return { error: PAGE_TEST_REFUSE.stopped(letter) };
      await ask(tx, by, page, test, "promote", letter, note, now);
      return "asked";
    }
    const made = await promote(tx, by, page, test, letter, "promoted", now);
    return made ?? "promoted";
  });
  if (refused(done)) return done;
  forgetServedTests();
  return { outcome: done, view: (await pageTestView(db, testId))! };
}

export async function releasePageTestAsk(db: Db, by: User, testId: string, opts: { fingerprint?: unknown }): Promise<Refused | TestOutcome> {
  if (by.kind !== "person") return { error: PAGE_TEST_REFUSE.personOnly };
  const done = await db.transaction(async (tx): Promise<Refused | "started" | "promoted"> => {
    const found = await lockedTest(tx, testId);
    if (refused(found)) return found;
    const { test, page } = found;
    // Taken under the lock: it binds the frozen versions, the split, the switch and the address, so a change since the person looked is refused.
    const view = await pageTestView(tx, testId);
    if (!view?.ask || page.archivedAt) return { error: PAGE_TEST_REFUSE.noLongerWaiting };
    if (opts.fingerprint !== view.ask.fingerprint) return { error: PAGE_TEST_REFUSE.changed };
    const now = new Date();
    // A refusal writes nothing but the asker's notice: the ask stays waiting. Everything that can refuse runs before
    // anything is written.
    const refuseIt = async (why: Refused): Promise<Refused> => {
      await tellPerson(tx, test.askedBy, { topic: "answers", tone: "warning", title: PAGE_TEST_WORDS.releaseRefusedTitle(await nameOf(tx, by.id), test.askedAction!, test.askedLetter, page.name), body: why.error, href: `/pages/${page.id}#test` }, by.id, true);
      return why;
    };
    let outcome: "started" | "promoted";
    if (test.askedAction === "start") {
      if (test.state !== "draft") return { error: PAGE_TEST_REFUSE.noLongerWaiting };
      if (!page.liveVersionId) return refuseIt({ error: PAGE_TEST_REFUSE.notLive });
      // Every variant was frozen when the start was asked; one that was not is never started unseen.
      const variants = await tx.select({ letter: pageTestVariants.letter, document: pageVersions.document }).from(pageTestVariants).leftJoin(pageVersions, eq(pageVersions.id, pageTestVariants.versionId)).where(eq(pageTestVariants.testId, testId)).orderBy(asc(pageTestVariants.letter));
      const unfrozen = variants.find((v) => !v.document);
      if (unfrozen) return refuseIt({ error: PAGE_TEST_REFUSE.notFrozen(unfrozen.letter) });
      // Each frozen version is checked again: a form archived since stops it.
      for (const v of variants) {
        const stops = await blocker(tx, v.document!, page.domainId);
        if (stops) return refuseIt({ error: PAGE_TEST_REFUSE.variantStops(v.letter, stops) });
      }
      await goLive(tx, by, page, { ...test, state: "draft" }, now);
      outcome = "started";
    } else {
      const made = await promote(tx, by, page, test, test.askedLetter!, "promoted", now);
      if (made) return refuseIt(made);
      outcome = "promoted";
    }
    await tx.update(pageTests).set({ answer: "released", answeredAt: now, answeredBy: by.id, updatedAt: now }).where(eq(pageTests.id, testId));
    await writeAudit(tx, { actor: actorOf(by), action: "page.test_ask_released", targetType: "page", targetId: page.id, meta: { test: testId, action: test.askedAction } });
    await tellPerson(tx, test.askedBy, { topic: "answers", tone: "success", title: PAGE_TEST_WORDS.releasedTitle(await nameOf(tx, by.id), test.askedAction!, test.askedLetter, page.name), body: PAGE_TEST_WORDS.releasedBody, href: `/pages/${page.id}#test` }, by.id);
    return outcome;
  });
  if (refused(done)) return done;
  forgetServedTests();
  return { outcome: done, view: (await pageTestView(db, testId))! };
}

export async function sendBackPageTestAsk(db: Db, by: User, testId: string, reason: unknown): Promise<Refused | PageTestView> {
  if (by.kind !== "person") return { error: PAGE_TEST_REFUSE.personOnly };
  const why = typeof reason === "string" ? reason.replace(/\s+/g, " ").trim() : "";
  if (!why) return { error: PAGE_TEST_REFUSE.sayWhy };
  if (why.length > TEST_LIMITS.sendBack) return { error: PAGE_TEST_REFUSE.reasonLong };
  const done = await db.transaction(async (tx): Promise<Refused | null> => {
    const found = await lockedTest(tx, testId);
    if (refused(found)) return found;
    const { test, page } = found;
    if (!test.askedAt || test.answeredAt) return { error: PAGE_TEST_REFUSE.noLongerWaiting };
    const now = new Date();
    await tx.update(pageTests).set({ answer: "sent_back", answeredAt: now, answeredBy: by.id, answerNote: why, updatedAt: now }).where(eq(pageTests.id, testId));
    await writeAudit(tx, { actor: actorOf(by), action: "page.test_ask_sent_back", targetType: "page", targetId: page.id, meta: { test: testId, action: test.askedAction } });
    await tellPerson(tx, test.askedBy, { topic: "answers", tone: "warning", title: PAGE_TEST_WORDS.sentBackTitle(await nameOf(tx, by.id), test.askedAction!, page.name), body: why, href: `/pages/${page.id}#test` }, by.id);
    return null;
  });
  if (done) return done;
  return (await pageTestView(db, testId))!;
}

/**
 * Only while the page still serves the variant the newest promotion made live. Not held: it puts back what a person
 * had live moments before. A tool undoes only what the test did by itself; a person's own Make it the page is undone
 * by a person.
 */
export async function undoPageTestPromotion(db: Db, by: User, testId: string, via: Via): Promise<Refused | PageTestView> {
  const done = await db.transaction(async (tx): Promise<Refused | null> => {
    const found = await lockedTest(tx, testId);
    if (refused(found)) return found;
    const { test, page } = found;
    if ((test.endedHow !== "promoted" && test.endedHow !== "auto") || test.undoneAt || !test.winnerVariantId) return { error: PAGE_TEST_REFUSE.nothingToUndo };
    if ((by.kind === "agent" || via === "tool") && test.endedHow !== "auto") return { error: PAGE_TEST_REFUSE.undoOwnByPerson };
    if (await otherOpen(tx, test)) return { error: PAGE_TEST_REFUSE.otherOpen };
    const [winner] = await tx.select({ versionId: pageTestVariants.versionId }).from(pageTestVariants).where(eq(pageTestVariants.id, test.winnerVariantId)).limit(1);
    if (!winner || page.liveVersionId !== winner.versionId) return { error: PAGE_TEST_REFUSE.movedOn };
    const now = new Date();
    const [made] = await tx.select({ document: pageVersions.document }).from(pageVersions).where(eq(pageVersions.id, winner.versionId!)).limit(1);
    const [back] = test.replacedVersionId ? await tx.select({ document: pageVersions.document }).from(pageVersions).where(eq(pageVersions.id, test.replacedVersionId)).limit(1) : [];
    // The version put back is checked as every way to live is.
    const stops = back ? await blocker(tx, back.document, page.domainId) : null;
    if (stops) return { error: stops };
    const draftBack = made && back && sameDocument(made.document, page.draft) ? { draft: back.document, draftUpdatedAt: now } : {};
    await tx
      .update(pages)
      // Whoever put it back is who put that version live, now.
      .set({ liveVersionId: test.replacedVersionId, updatedAt: now, ...draftBack, ...(test.replacedVersionId ? { publishedAt: now, publishedBy: by.id } : { unpublishedAt: now, unpublishedBy: by.id }) })
      .where(eq(pages.id, page.id));
    await tx.update(pageTests).set({ undoneAt: now, undoneBy: by.id, updatedAt: now }).where(eq(pageTests.id, testId));
    await writeAudit(tx, { actor: actorOf(by), action: "page.test_promotion_undone", targetType: "page", targetId: page.id, meta: { test: testId } });
    return null;
  });
  if (done) return done;
  forgetServedTests();
  return (await pageTestView(db, testId))!;
}

// A test a tool's ask waits on is left to the person.

export async function promoteClearLeaders(db: Db, now = new Date()): Promise<number> {
  const candidates = await db
    .select({ id: pageTests.id })
    .from(pageTests)
    .where(and(eq(pageTests.state, "running"), eq(pageTests.autoPromote, true), sql`(${pageTests.askedAt} IS NULL OR ${pageTests.answeredAt} IS NOT NULL)`));
  let made = 0;
  for (const { id } of candidates) {
    const finding: TestFinding = runningFinding(await testCounts(db, id));
    if (!finding.clear || !finding.leader) continue;
    const letter = finding.leader as PageTestLetter;
    const done = await db.transaction(async (tx): Promise<boolean> => {
      const found = await lockedTest(tx, id);
      if (refused(found)) return false;
      const { test, page } = found;
      // Only a live page: a page a person took down stays down.
      if (test.state !== "running" || !test.autoPromote || page.archivedAt || !page.liveVersionId || (test.askedAt && !test.answeredAt)) return false;
      // A leader already the page (A, with the page unchanged) ends the test kept as it stood.
      const [variant] = await tx.select().from(pageTestVariants).where(and(eq(pageTestVariants.testId, id), eq(pageTestVariants.letter, letter))).limit(1);
      if (variant?.versionId === page.liveVersionId) {
        await tx.update(pageTests).set({ state: "ended", endedAt: now, endedHow: "kept", winnerVariantId: variant!.id, updatedAt: now }).where(eq(pageTests.id, id));
        await writeAudit(tx, { actor: { type: "system" }, action: "page.test_ended", targetType: "page", targetId: page.id, meta: { test: id, was: "running", leader: letter } });
        // Nothing changed, so the bell says so, with nothing to undo.
        await tellManagers(tx, { topic: "answers", tone: "success", title: PAGE_TEST_WORDS.keptTitle(letter, page.name), body: `${finding.sentence} ${PAGE_TEST_WORDS.keptBody}`, href: `/pages/${page.id}#test`, groupKey: `page:${page.id}:test` });
        return true;
      }
      const refusedNow = await promote(tx, null, page, test, letter, "auto", now);
      if (refusedNow) return false;
      await tellManagers(tx, { topic: "answers", tone: "success", title: PAGE_TEST_WORDS.autoTitle(letter, page.name), body: `${finding.sentence} ${PAGE_TEST_WORDS.autoBody}`, href: `/pages/${page.id}#test`, groupKey: `page:${page.id}:test` });
      return true;
    });
    if (done) made += 1;
  }
  if (made) forgetServedTests();
  return made;
}

export async function pagesTesting(dbx: DbOrTx, pageIds: readonly string[]): Promise<Set<string>> {
  if (!pageIds.length) return new Set();
  const rows = await dbx.select({ pageId: pageTests.pageId }).from(pageTests).where(and(inArray(pageTests.pageId, [...pageIds]), eq(pageTests.state, "running")));
  return new Set(rows.map((r) => r.pageId));
}

export async function waitingTests(dbx: DbOrTx): Promise<Array<{ test: PageTestRow; page: { id: string; name: string; slug: string; domainId: string | null; isHome: boolean }; address: string; askerName: string | null; askerAgent: boolean }>> {
  const rows = await dbx
    .select({ test: pageTests, page: { id: pages.id, name: pages.name, slug: pages.slug, domainId: pages.domainId, isHome: pages.isHome }, host: pageDomains.host, askerName: users.name, askerKind: users.kind })
    .from(pageTests)
    .innerJoin(pages, eq(pages.id, pageTests.pageId))
    .leftJoin(pageDomains, eq(pageDomains.id, pages.domainId))
    .leftJoin(users, eq(users.id, pageTests.askedBy))
    .where(and(isNotNull(pageTests.askedAt), isNull(pageTests.answeredAt), isNull(pages.archivedAt), ne(pageTests.state, "ended")))
    .orderBy(asc(pageTests.askedAt));
  return rows.map((r) => ({ test: r.test, page: r.page, address: pageAddress(r.page, r.host ? { host: r.host } : null), askerName: r.askerName, askerAgent: r.askerKind === "agent" }));
}
