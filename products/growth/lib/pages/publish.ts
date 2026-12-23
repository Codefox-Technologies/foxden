import { and, eq, isNotNull, isNull, sql } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { actorOf, writeAudit, type Stopper } from "@/lib/audit/write";
import type { User } from "@/lib/auth/session";
import type { Db, Tx } from "@/lib/db/client";
import { pages, pageVersions, users } from "@/lib/db/schema";
import { placeShowsForms } from "@/lib/forms/ask-pampas";
import { newId } from "@/lib/ids";
import { tellManagers, tellPerson } from "@/lib/notifications/tell";
import type { Via } from "@/lib/outward/hold";
import { checkPage, firstFix, PAGE_BLOCK_LABEL, type PageDocument } from "./document";
import { formIdsOf, pageFacts } from "./findings";
import { pageFingerprint, releaseFingerprint, sameDocument } from "./fingerprint";
import { publishRight } from "./hold";
import { closeOpenAsk, closeWaitingStart, endRunningTest, nameChanged, type PageRow, type PageVersionRow } from "./pages";
import { pageWordsStop } from "./quotes";
import { pagePublished } from "@/lib/outgoing-events/publishing";
import { placeholdersInDocument } from "@/lib/studio/placeholders";
import { PLACEHOLDER_WORDS } from "@/lib/studio/words";
import { PAGE_REFUSE } from "./words";

/**
 * The one way a page leaves its draft. Every publish and every ask freezes the draft into a numbered version, never
 * changed after (the migration's trigger). Before anything goes live the checks run again on the exact document, and
 * any `fix` refuses it. A person who publishes what a tool asked for publishes exactly that version, never the draft
 * as it stands now. Taking a page off the web is never held.
 */

export const ASK_NOTE_MAX = 500;
export const SEND_BACK_MAX = 300;

async function locked(tx: Tx, id: string): Promise<PageRow | null> {
  const [row] = await tx.select().from(pages).where(eq(pages.id, id)).for("update").limit(1);
  return row ?? null;
}

export async function nextNumber(tx: Tx, pageId: string): Promise<number> {
  const [row] = await tx.select({ n: sql<number>`coalesce(max(${pageVersions.number}), 0)::int` }).from(pageVersions).where(eq(pageVersions.pageId, pageId));
  return (row?.n ?? 0) + 1;
}

async function openAsk(tx: Tx, pageId: string): Promise<PageVersionRow | null> {
  const [row] = await tx.select().from(pageVersions).where(and(eq(pageVersions.pageId, pageId), isNotNull(pageVersions.askedAt), isNull(pageVersions.answeredAt))).limit(1);
  return row ?? null;
}

/** Its checks, then a customer's words. A test's variants go through it too, as each is going live. */
export async function blocker(tx: Tx, doc: PageDocument, domainId: string | null): Promise<string | null> {
  const { problems } = checkPage(doc, { facts: await pageFacts(tx as unknown as Db, doc, domainId) });
  const first = firstFix(problems) ?? (await pageWordsStop(tx, doc));
  if (first) return PAGE_REFUSE.cannotGoLive(first);
  const found = placeholdersInDocument(doc);
  return found.length ? PLACEHOLDER_WORDS.page(found) : null;
}

export async function nameOf(tx: Tx, userId: string): Promise<string> {
  const [row] = await tx.select({ name: users.name, email: users.email }).from(users).where(eq(users.id, userId)).limit(1);
  return row?.name || row?.email || "Someone";
}

export type PublishOutcome = { outcome: "published" | "asked"; page: PageRow; version: PageVersionRow };

/** A person publishing their own draft while an ask waits closes that ask. */
export async function publishPage(db: Db, by: User, id: string, opts: { via: Via; fingerprint?: unknown; note?: unknown }): Promise<Refused | PublishOutcome> {
  const right = await publishRight(db, by, opts.via);
  const note = typeof opts.note === "string" ? opts.note.trim() : "";
  if (note.length > ASK_NOTE_MAX) return { error: `Keep the note under ${ASK_NOTE_MAX} characters.` };
  return db.transaction(async (tx): Promise<Refused | PublishOutcome> => {
    const page = await locked(tx, id);
    if (!page) return { error: PAGE_REFUSE.notFound(id) };
    if (page.archivedAt) return { error: PAGE_REFUSE.archived };
    // A person's Publish carries what their page drew, always: one without it is refused, never read as "no check". A
    // tool may pass the one `get_page` answered.
    const given = typeof opts.fingerprint === "string" ? opts.fingerprint : "";
    if (opts.via === "screen" && given !== pageFingerprint(page)) return { error: PAGE_REFUSE.changed };
    if (opts.via === "tool" && given !== "" && given !== pageFingerprint(page)) return { error: PAGE_REFUSE.changed };
    const waiting = await openAsk(tx, id);
    if (right === "ask" && waiting) return { error: PAGE_REFUSE.waitsAlready };
    const stops = await blocker(tx, page.draft, page.domainId);
    if (stops) return { error: stops };
    if (right === "publish" && page.liveVersionId) {
      const [live] = await tx.select({ document: pageVersions.document, name: pageVersions.name }).from(pageVersions).where(eq(pageVersions.id, page.liveVersionId)).limit(1);
      if (live && sameDocument(live.document, page.draft) && !nameChanged(live, page)) return { error: PAGE_REFUSE.nothingNew };
    }
    const now = new Date();
    const number = await nextNumber(tx, id);
    const [version] = await tx
      .insert(pageVersions)
      .values({
        id: newId("pgv"),
        pageId: id,
        number,
        document: page.draft,
        formIds: formIdsOf(page.draft),
        name: page.name,
        madeBy: by.id,
        madeAt: now,
        ...(right === "ask" ? { askedBy: by.id, askedAt: now, askNote: note || null } : { publishedAt: now }),
      })
      .returning();
    if (right === "ask") {
      await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "page.asked", targetType: "page", targetId: id, meta: { version: number } });
      await tellManagers(tx, { topic: "asks", tone: "warning", title: `${await nameOf(tx, by.id)} asks to publish ${page.name}`, body: "It waits for you: publish it, or send it back with a reason.", href: `/pages/${id}`, groupKey: `page:${id}` });
      return { outcome: "asked", page, version: version! };
    }
    if (waiting) await closeOpenAsk(tx, id, by, now);
    await endRunningTest(tx, id, by, now, "published");
    await closeWaitingStart(tx, page, by, now);
    const [row] = await tx.update(pages).set({ liveVersionId: version!.id, publishedAt: now, publishedBy: by.id, updatedAt: now }).where(eq(pages.id, id)).returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "page.published", targetType: "page", targetId: id, meta: { version: number, via: opts.via } });
    await pagePublished(tx, row!, version!, by.id, now);
    if (version!.formIds.length) await placeShowsForms(tx, id);
    return { outcome: "published", page: row!, version: version! };
  });
}

async function askedVersion(tx: Tx, versionId: string): Promise<Refused | { page: PageRow; version: PageVersionRow }> {
  const [version] = await tx.select().from(pageVersions).where(eq(pageVersions.id, versionId)).limit(1);
  if (!version) return { error: PAGE_REFUSE.noLongerWaiting };
  const page = await locked(tx, version.pageId);
  const [fresh] = await tx.select().from(pageVersions).where(eq(pageVersions.id, versionId)).for("update").limit(1);
  if (!page || !fresh || page.archivedAt || !fresh.askedAt || fresh.answeredAt) return { error: PAGE_REFUSE.noLongerWaiting };
  return { page, version: fresh };
}

/** A person's act (no tool does this); the checks run again on that version. */
export async function publishAsked(db: Db, by: User, versionId: string, opts: { fingerprint?: unknown } = {}): Promise<Refused | PublishOutcome> {
  if (by.kind !== "person") return { error: PAGE_REFUSE.personOnly };
  return db.transaction(async (tx): Promise<Refused | PublishOutcome> => {
    const found = await askedVersion(tx, versionId);
    if ("error" in found) return found;
    const { page, version } = found;
    // Bound to what the person saw: this version, at this address. Without it, or with the page moved since, refused.
    if (opts.fingerprint !== releaseFingerprint({ versionId, slug: page.slug, domainId: page.domainId, isHome: page.isHome })) return { error: PAGE_REFUSE.changed };
    const stops = await blocker(tx, version.document, page.domainId);
    if (stops) return { error: stops };
    const now = new Date();
    await endRunningTest(tx, page.id, by, now, "published");
    await closeWaitingStart(tx, page, by, now);
    const [answered] = await tx.update(pageVersions).set({ answer: "published", answeredAt: now, answeredBy: by.id, publishedAt: version.publishedAt ?? now }).where(eq(pageVersions.id, versionId)).returning();
    const [row] = await tx.update(pages).set({ liveVersionId: versionId, publishedAt: now, publishedBy: by.id, updatedAt: now }).where(eq(pages.id, page.id)).returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "page.ask_published", targetType: "page", targetId: page.id, meta: { version: version.number, asked_by: version.askedBy } });
    await pagePublished(tx, row!, version, by.id, now);
    if (version.formIds.length) await placeShowsForms(tx, page.id);
    await tellPerson(tx, version.askedBy, { topic: "answers", tone: "success", title: `${await nameOf(tx, by.id)} published ${page.name}`, body: `Version ${version.number}, as you asked, is live.`, href: `/pages/${page.id}` }, by.id);
    return { outcome: "published", page: row!, version: answered! };
  });
}

export async function sendBackPage(db: Db, by: User, versionId: string, reason: unknown): Promise<Refused | { page: PageRow; version: PageVersionRow }> {
  if (by.kind !== "person") return { error: PAGE_REFUSE.personOnly };
  const why = typeof reason === "string" ? reason.replace(/\s+/g, " ").trim() : "";
  if (!why) return { error: PAGE_REFUSE.sayWhy };
  if (why.length > SEND_BACK_MAX) return { error: `Keep the reason under ${SEND_BACK_MAX} characters.` };
  return db.transaction(async (tx): Promise<Refused | { page: PageRow; version: PageVersionRow }> => {
    const found = await askedVersion(tx, versionId);
    if ("error" in found) return found;
    const { page, version } = found;
    const [answered] = await tx.update(pageVersions).set({ answer: "sent_back", answeredAt: new Date(), answeredBy: by.id, answerNote: why }).where(eq(pageVersions.id, versionId)).returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "page.sent_back", targetType: "page", targetId: page.id, meta: { version: version.number } });
    await tellPerson(tx, version.askedBy, { topic: "answers", tone: "warning", title: `${await nameOf(tx, by.id)} sent back ${page.name}`, body: why, href: `/pages/${page.id}` }, by.id);
    return { page, version: answered! };
  });
}

/** Anyone, tools included, the hold or not. */
export async function unpublishPage(db: Db, by: Stopper, id: string): Promise<Refused | { page: PageRow; changed: boolean }> {
  return db.transaction(async (tx) => {
    const page = await locked(tx, id);
    if (!page) return { error: PAGE_REFUSE.notFound(id) };
    if (!page.liveVersionId) return { page, changed: false };
    const now = new Date();
    // Nothing puts the page back on the web but a person's publish.
    await endRunningTest(tx, id, by, now, "unpublished");
    const [row] = await tx.update(pages).set({ liveVersionId: null, unpublishedAt: now, unpublishedBy: by?.id ?? null, updatedAt: now }).where(eq(pages.id, id)).returning();
    await writeAudit(tx, { actor: actorOf(by), action: "page.unpublished", targetType: "page", targetId: id });
    return { page: row!, changed: true };
  });
}

export async function restorePageVersion(db: Db, by: User, id: string, number: unknown): Promise<Refused | PageRow> {
  const n = typeof number === "number" ? number : Number(number);
  return db.transaction(async (tx) => {
    const page = await locked(tx, id);
    if (!page) return { error: PAGE_REFUSE.notFound(id) };
    if (page.archivedAt) return { error: PAGE_REFUSE.archived };
    const [version] = Number.isInteger(n) && n > 0 ? await tx.select().from(pageVersions).where(and(eq(pageVersions.pageId, id), eq(pageVersions.number, n))).limit(1) : [];
    if (!version) return { error: PAGE_REFUSE.noVersion(String(number)) };
    if (sameDocument(version.document, page.draft)) return page;
    const now = new Date();
    const [row] = await tx.update(pages).set({ draft: version.document, draftUpdatedAt: now, draftUpdatedBy: by.id, updatedAt: now }).where(eq(pages.id, id)).returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "page.version_restored", targetType: "page", targetId: id, meta: { version: n } });
    return row!;
  });
}

export function changesBetween(before: PageDocument | null, after: PageDocument, names?: { live: string; now: string }): string[] {
  if (!before) return ["The whole page, for the first time"];
  const out: string[] = [];
  if (names && nameChanged({ name: names.live }, { name: names.now, draft: after })) out.push("Its name, which is its title");
  const was = new Map(before.blocks.map((b) => [b.id, b]));
  const now = new Map(after.blocks.map((b) => [b.id, b]));
  for (const b of after.blocks) {
    const old = was.get(b.id);
    if (!old) out.push(`${PAGE_BLOCK_LABEL[b.type]} added`);
    else if (!sameDocument({ ...before, blocks: [old] }, { ...before, blocks: [b] })) out.push(`${PAGE_BLOCK_LABEL[b.type]} changed`);
  }
  for (const b of before.blocks) if (!now.has(b.id)) out.push(`${PAGE_BLOCK_LABEL[b.type]} taken out`);
  const order = before.blocks.map((b) => b.id).filter((x) => now.has(x)).join(",") !== after.blocks.map((b) => b.id).filter((x) => was.has(x)).join(",");
  if (order) out.push("Blocks moved");
  if (!sameDocument({ ...before, blocks: [] }, { ...after, blocks: [] })) out.push("Page settings changed");
  return out;
}

