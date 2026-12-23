import { pampasOrigin } from "@/lib/forms/pampas-link";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { env } from "@/lib/config/env";
import type { Db, DbOrTx } from "@/lib/db/client";
import { forms, pageDomains, topics, users } from "@/lib/db/schema";
import { bookingPageOf } from "@/lib/booking/http";
import { bookingOn } from "@/lib/booking/people";
import { confirmationCanGo } from "@/lib/forms/signup";
import { pampasLink } from "@/lib/forms/pampas-client";
import { guideFacts as readGuideFacts, guideViews as readGuideViews } from "@/lib/guides/guides";
import { checkPage, everyPageBlock, type FormFacts, type GuideFacts, type PageDocument, type PageFacts } from "./document";
import type { FormView, GuideView } from "./render";

/** Read fresh before anything goes live. */

export async function formFacts(dbx: DbOrTx, ids?: readonly string[]): Promise<FormFacts[]> {
  if (ids && ids.length === 0) return [];
  const rows = await dbx
    .select()
    .from(forms)
    .where(ids ? inArray(forms.id, [...ids]) : and(isNull(forms.archivedAt), eq(forms.kind, "growth")))
    .orderBy(asc(forms.createdAt), asc(forms.id))
    .limit(200);
  const topicIds = [...new Set(rows.flatMap((r) => r.topicIds))];
  const live = new Set(topicIds.length ? (await dbx.select({ id: topics.id }).from(topics).where(and(inArray(topics.id, topicIds), isNull(topics.archivedAt)))).map((t) => t.id) : []);
  return rows.map((r) => ({ id: r.id, name: r.name, kind: r.kind, archived: r.archivedAt !== null, liveTopics: r.topicIds.filter((t) => live.has(t)).length, confirm: r.confirm }));
}

/**
 * A form is `open` on the same terms as the one door that shows it (`lib/forms/show.ts`); else its block says
 * sign-ups are paused.
 */
export async function formViews(db: Db, ids?: readonly string[]): Promise<FormView[]> {
  if (ids && ids.length === 0) return [];
  const rows = await db
    .select()
    .from(forms)
    .where(ids ? inArray(forms.id, [...ids]) : and(isNull(forms.archivedAt), eq(forms.kind, "growth")))
    .orderBy(asc(forms.createdAt), asc(forms.id))
    .limit(200);
  const topicIds = [...new Set(rows.flatMap((r) => r.topicIds))];
  const live = new Set(topicIds.length ? (await db.select({ id: topics.id }).from(topics).where(and(inArray(topics.id, topicIds), isNull(topics.archivedAt)))).map((t) => t.id) : []);
  const canTake = rows.length > 0 && pampasLink() !== null && (await confirmationCanGo(db));
  return rows.map((r) => {
    const state: FormView["state"] = r.archivedAt ? "archived" : r.switchedOffAt || !r.pampasForm?.address || !r.topicIds.some((t) => live.has(t)) || !canTake ? "closed" : "open";
    return { id: r.id, key: r.publicKey, title: r.title, state };
  });
}

export const formIdsOf = (doc: Pick<PageDocument, "blocks">): string[] => [...new Set([...everyPageBlock(doc)].flatMap(({ block }) => (block.type === "form" && block.formId ? [block.formId] : [])))];

export const guideIdsOf = (doc: Pick<PageDocument, "blocks">): string[] => [...new Set(doc.blocks.flatMap((b) => (b.type === "guide" && b.guideId ? [b.guideId] : [])))];

export const guideFacts = (dbx: DbOrTx, ids: readonly string[]): Promise<GuideFacts[]> => readGuideFacts(dbx, ids);

export const guideViews = (db: Db, ids: readonly string[], now?: Date): Promise<Record<string, GuideView>> => readGuideViews(db, ids, now);

export async function pageOrigin(dbx: DbOrTx, domainId: string | null): Promise<{ origin: string; domain: typeof pageDomains.$inferSelect | null }> {
  if (!domainId) return { origin: new URL(env().BASE_URL).origin, domain: null };
  const [domain] = await dbx.select().from(pageDomains).where(eq(pageDomains.id, domainId)).limit(1);
  return { origin: domain ? `https://${domain.host}` : new URL(env().BASE_URL).origin, domain: domain ?? null };
}

/** Undefined for a document with no such block, so Arctic is asked nothing for it. */
async function bookingFacts(db: Db, doc: Pick<PageDocument, "blocks">): Promise<PageFacts["booking"]> {
  const ids = [...new Set(doc.blocks.flatMap((b) => (b.type === "booking" && b.userId ? [b.userId] : [])))];
  if (!doc.blocks.some((b) => b.type === "booking")) return undefined;
  if (!bookingOn()) return { linked: false, people: new Map() };
  const people = ids.length ? await db.select({ id: users.id, name: users.name, email: users.email }).from(users).where(and(inArray(users.id, ids), eq(users.kind, "person"))) : [];
  const pages = await Promise.all(people.map((p) => bookingPageOf(p.email)));
  return { linked: true, people: new Map(people.map((p, i) => [p.id, { name: p.name, page: pages[i] === "wait" ? "wait" : pages[i] !== "off" && Boolean((pages[i] as { url: string | null }).url) }])) };
}

export async function pageFacts(db: Db, doc: Pick<PageDocument, "blocks">, domainId: string | null): Promise<PageFacts> {
  const [facts, guides, canGo, at, booking] = await Promise.all([formFacts(db, formIdsOf(doc)), guideFacts(db, guideIdsOf(doc)), confirmationCanGo(db), pageOrigin(db, domainId), bookingFacts(db, doc)]);
  return {
    ...(booking ? { booking } : {}),
    forms: new Map(facts.map((f) => [f.id, f])),
    guides: new Map(guides.map((g) => [g.id, g])),
    confirmationCanGo: canGo,
    pampasOrigin: pampasOrigin(),
    pageOrigin: at.origin,
    domainNotReady: at.domain && at.domain.state !== "ready" ? at.domain.host : null,
  };
}

export async function checkPageNow(db: Db, input: unknown, domainId: string | null) {
  const read = checkPage(input);
  if (!read.document) return read;
  return checkPage(read.document, { facts: await pageFacts(db, read.document, domainId) });
}
