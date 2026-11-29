/**
 * An overview's facts (H6), without AI: what Library holds about one space for one
 * outside party, read as the brain's agent, for every reader of the page it writes there.
 *
 * - **Only what every reader of the page reads.** The page sits in the space, so its sources are the space's own live
 *   pages (`everyReaderReads`, lib/links/queries.ts, holds for each), never a template, a rendition (its doc is the
 *   page), a briefing or the brain's own folders, and never a page marked confidential (counted in `heldBack`, nothing
 *   copied, not even a title). A version that may not go out (flagged for a credential, purged) gives nothing either.
 * - **The calls,** the brain's call pages (B2, keyed `calls/`), dated by the call.
 * - **What was sent,** only for a page with a key, and only what `sent_versions` already tells any reader of the space
 *   about it (lib/history/sent-versions.ts, which answers by key): a version added or published in a room, shared by
 *   email or link pinned to it, or recorded as sent another way, with the day. Never which room, who received it, who
 *   sent it or the note, and nothing of a page with no key, whose sends only its editors see (`page_history`'s sent
 *   record). A room's name and activity are its own people's (`roomFor`), so room visits and signatures stay in the
 *   live briefing, and the page says so.
 * - **What changed** since the page was last kept (or the last fortnight): each page's newest version.
 * - **The deal:** the deal the space is linked to, else the deal its newest call was filed with, else (while the
 *   deal-stage moment is on, H12) the deal of its company the brain last heard move in Fennec. Its stage, Fennec's,
 *   through the deal lookup Library already makes (`library.deal.read`), only where an admin chose to show it
 *   (`showStage`): otherwise Fennec is not asked, and the page links the deal alone. No deal, no line: Fennec has no
 *   lookup from a company to its deals for Library, and none is added here.
 * - **Delivery** (H12): while the deal-stage moment is on and the stage is shown, the deals of the space the brain heard
 *   move (`brain_deal_moves`, those last heard won first), each asked of Fennec again now, and those Fennec says are
 *   won, with the day it says each was won. Never what the moment's row says: only what Fennec answers at this run.
 *
 * - **What kind of source each page is** (`is`, ./render.ts `SourceIs`), only where Library holds something that says:
 *   a call page is a record of what was said; a sent version went to them; a version marked as outside text
 *   (`untrusted_sources`) came from outside the organisation; a page whose import kind, front matter type, title or
 *   first heading names it as preparation (`PLAN_KIND`, `PLAN_WORDS`: a script, a call sheet, prep, an agenda, talking
 *   points) is our own plan, which says what we intend and never what happened; any other file or page is only that.
 * - **The first time, broadly** (`broad`; production: the first page read 4 of a space's 19 pages): more
 *   calls and sent versions (`PAGE_FIRST`), then every other page the same rule lets every reader read, documents from
 *   outside first, then pages and files, then our own plans, each list newest first, up to `PAGE_FIRST.pages` in all.
 *   The same filter as any run: nothing confidential, nothing that may not go out.
 *
 * Bounded: each list is read newest first and cut (`PAGE_LIMITS`); `sources` is what the model may be sent, in order.
 */
import { and, desc, eq, gt, inArray, isNotNull, isNull, notLike, or, sql } from "drizzle-orm";
import type { FennecDealAnswer } from "@codefox/shared/contracts/library-fennec.ts";
import type { DbOrTx } from "@/lib/db/client";
import { brainCallPages, brainCalls, brainDealMoves, outsideSends, pages, roomItems, roomPublications, shares, untrustedSources, versions, type PageKind } from "@/lib/db/schema";
import { dayStart } from "@/lib/history/sent";
import { readDeal, type Looked, type LookupFailure } from "@/lib/integrations/fennec/lookup";
import { everyReaderReads } from "@/lib/links/queries";
import { deliverable } from "@/lib/outsiders/deliver";
import { OVERVIEW_KEY } from "./key";
import { getSpace, type Viewer } from "@/lib/spaces/access";
import type { Cite } from "../brief/assemble";
import { callKey } from "../listen/render";
import type { SourceIs, SourceLine, Stage, TimelineLine, Won } from "./render";

export const PAGE_LIMITS = { calls: 4, sent: 4, changed: 4, timeline: 30, scan: 200, sinceDays: 14, deals: 5 } as const;
/** What a space's first overview reads (`broad`): more calls and sent versions, and at most this many pages in all. */
export const PAGE_FIRST = { calls: 12, sent: 8, pages: 40 } as const;

/** An import's own word for a page that is our preparation (`client_meta.kind`), or a page's front matter `type`. */
const PLAN_KIND = /^(?:script|prep|preparation|call[ _-]?prep|call[ _-]?sheet|call[ _-]?plan|plan|agenda|talking[ _-]?points|internal[ _-]?notes?)$/i;
/** A title or first heading that names a page as our preparation. Narrow on purpose: "plan" or "strategy" alone may be theirs. */
const PLAN_WORDS = /\b(?:prep|preparation|script|call sheet|cheat sheet|call plan|meeting plan|account plan|talking points|agenda|playbook|battle ?card|internal)\b/i;

/** Whether a page is our own preparation, by what Library holds of it: its import kind, its front matter type, its title or its first heading. */
export function isPlan(page: { title: string; importKind?: string | null }, markdown: string | null): boolean {
  if (page.importKind && PLAN_KIND.test(page.importKind.trim())) return true;
  if (PLAN_WORDS.test(page.title)) return true;
  if (!markdown) return false;
  const front = /^---\n([\s\S]*?)\n---\n/.exec(markdown);
  const type = front ? /^type:\s*["']?([^"'\n]+?)["']?\s*$/m.exec(front[1]!)?.[1] : null;
  if (type && PLAN_KIND.test(type.trim())) return true;
  const heading = /^#{1,3}\s+(.+)$/m.exec(markdown.slice(front?.[0].length ?? 0, (front?.[0].length ?? 0) + 600))?.[1];
  return !!heading && PLAN_WORDS.test(heading);
}

export interface OverviewSource {
  pageId: string;
  title: string;
  kind: PageKind;
  versionId: string;
  version: number;
  /** Pinned to a version that was sent, rather than read at its latest. */
  sent: boolean;
  /** What kind of source it is, where Library holds something that says. */
  is: SourceIs;
}

export interface OverviewFacts {
  space: { id: string; slug: string; name: string };
  companyId: string | null;
  /** The deal the space is for, by id: what the page links in Fennec. */
  dealId: string | null;
  /** Its stage, only where an admin chose to show it. */
  stage: Stage | null;
  /**
   * Why there is no stage line: no deal known for the space, Fennec's lookup failed, or the deal is no longer this
   * space's (`elsewhere`: Fennec files it under another company now, so neither its stage nor its link is written).
   */
  stageWhy: "no-deal" | "not-found" | "elsewhere" | LookupFailure | null;
  /**
   * The space's won deals for its Delivery section (H12), newest win first; empty where none is won or the stage is not
   * shown; null where the section is to be left as it is (the moment off, or Fennec could not be asked just now).
   */
  delivery: Won[] | null;
  timeline: TimelineLine[];
  /** What the model may read, in order: the newest calls, then the newest sent versions, then what changed. */
  sources: OverviewSource[];
  /** Each source page, once, with why it is one: the Sources section (the newest calls, sends and changes, read or not). */
  sourceLines: SourceLine[];
  /**
   * Every page of the space every reader reads, by id, with why it would be a source: how a number a line still cites
   * is given its title again (./keep.ts), and never a page that is confidential now.
   */
  known: Map<string, { title: string; kind: PageKind; why: SourceLine["why"] }>;
  /** The day the space's oldest such page was made: the one dated fact for a timeline with no call and nothing sent. */
  firstPageAt: Date | null;
  /** Pages and versions left out: confidential, flagged for a credential, purged. */
  heldBack: number;
  since: Date;
  madeAt: Date;
}

export interface FactsDeps {
  /** Fennec's deal, by id (lib/integrations/fennec/lookup.ts `readDeal`); a test passes its own. */
  readDeal?: (organisationId: string, dealId: string) => Promise<Looked<FennecDealAnswer>>;
}

/** The brain's own pages (briefings, call and briefing folders) and the overview itself are never a source. */
const notOwn = and(or(isNull(pages.key), and(notLike(pages.key, "briefings/%"), notLike(pages.key, "brain/%"), sql`${pages.key} <> ${OVERVIEW_KEY}`)))!;
const liveSource = (org: string, spaceId: string) => and(eq(pages.organisationId, org), eq(pages.spaceId, spaceId), isNull(pages.trashedAt), isNull(pages.templateScope), isNull(pages.renditionOf), notOwn)!;

export async function assembleOverview(
  db: DbOrTx,
  viewer: Viewer,
  spaceId: string,
  opts: { since?: Date | null; now?: Date; showStage?: boolean; heard?: Date | null; shown?: string[]; /** The first time: read broadly (`PAGE_FIRST`). */ broad?: boolean } & FactsDeps = {},
): Promise<OverviewFacts | null> {
  const now = opts.now ?? new Date();
  const since = opts.since ?? new Date(now.getTime() - PAGE_LIMITS.sinceDays * 86_400_000);
  const space = await getSpace(db, viewer, { id: spaceId });
  if (!space) return null;
  const org = viewer.organisationId;
  // Its own pages only: every reader of the page reads each of them (the rule a link from it would be held to).
  if (!everyReaderReads(space, space.id)) return null;
  const candidates = await db
    .select({ id: pages.id, title: pages.title, kind: pages.kind, key: pages.key, confidential: pages.confidential, createdAt: pages.createdAt, meta: pages.clientMeta })
    .from(pages)
    .where(liveSource(org, space.id));
  const page = new Map(candidates.filter((p) => p.confidential !== true).map((p) => [p.id, p]));
  let heldBack = candidates.length - page.size;
  const cite = (pageId: string, version: number): Cite => ({ pageId, title: page.get(pageId)!.title, kind: page.get(pageId)!.kind, version, linked: true });

  const timeline: TimelineLine[] = [];
  const sources: OverviewSource[] = [];
  const why = new Map<string, SourceLine["why"]>();
  const addWhy = (pageId: string, what: SourceLine["why"][number]["what"], at: Date) => why.set(pageId, [...(why.get(pageId) ?? []), { what, at }]);

  // The calls, newest first, each as its page says it now.
  const filed = await db
    .select({ meetingId: brainCallPages.meetingId, payload: brainCalls.payload })
    .from(brainCallPages)
    .innerJoin(brainCalls, and(eq(brainCalls.organisationId, brainCallPages.organisationId), eq(brainCalls.meetingId, brainCallPages.meetingId)))
    .where(and(eq(brainCallPages.organisationId, org), eq(brainCallPages.spaceId, space.id)));
  const startedAt = new Map(filed.flatMap((f) => (f.payload ? [[callKey(f.meetingId), new Date(f.payload.startedAt)] as const] : [])));
  const calls: Array<{ source: OverviewSource; at: Date }> = [];
  // The newest calls only, by the call's own day (one with no row of its own last): no more are written.
  const callPages = candidates
    .filter((c) => page.has(c.id) && c.key?.startsWith("calls/"))
    .sort((a, b) => (startedAt.get(b.key!)?.getTime() ?? 0) - (startedAt.get(a.key!)?.getTime() ?? 0))
    .slice(0, PAGE_LIMITS.timeline);
  for (const p of callPages) {
    const d = await deliverable(db, { organisationId: org, pageId: p.id }, "latest");
    if (!d.ok) {
      heldBack++;
      continue;
    }
    calls.push({ source: { pageId: p.id, title: p.title, kind: p.kind, versionId: d.version.id, version: d.version.number, sent: false, is: "call" }, at: startedAt.get(p.key!) ?? d.version.createdAt });
  }
  calls.sort((a, b) => b.at.getTime() - a.at.getTime());
  for (const c of calls) {
    timeline.push({ at: c.at, what: "call", cite: cite(c.source.pageId, c.source.version) });
    addWhy(c.source.pageId, "call", c.at);
  }
  sources.push(...calls.slice(0, opts.broad ? PAGE_FIRST.calls : PAGE_LIMITS.calls).map((c) => c.source));
  const recent = new Set(calls.slice(0, PAGE_LIMITS.calls).map((c) => c.source.pageId));

  // What was sent: a room's add or publish, a share pinned to the version, a send recorded another way.
  const inSpace = and(eq(pages.organisationId, org), eq(pages.spaceId, space.id), isNull(pages.trashedAt))!;
  const roomSends = await db
    .select({ pageId: roomItems.pageId, number: roomPublications.version, at: roomPublications.publishedAt })
    .from(roomPublications)
    .innerJoin(roomItems, and(eq(roomItems.organisationId, roomPublications.organisationId), eq(roomItems.id, roomPublications.itemId)))
    .innerJoin(pages, and(eq(pages.organisationId, roomItems.organisationId), eq(pages.id, roomItems.pageId)))
    .where(and(inSpace, inArray(roomPublications.action, ["added", "published"]), isNotNull(roomPublications.version)))
    .orderBy(desc(roomPublications.publishedAt))
    .limit(PAGE_LIMITS.scan);
  const shareSends = await db
    .select({ pageId: shares.pageId, kind: shares.kind, number: versions.number, at: shares.createdAt })
    .from(shares)
    .innerJoin(versions, and(eq(versions.organisationId, shares.organisationId), eq(versions.id, shares.versionId)))
    .innerJoin(pages, and(eq(pages.organisationId, shares.organisationId), eq(pages.id, shares.pageId)))
    .where(and(inSpace, inArray(shares.kind, ["email", "link"]), eq(shares.followsLatest, false), isNull(shares.revokedAt)))
    .orderBy(desc(shares.createdAt))
    .limit(PAGE_LIMITS.scan);
  const outside = await db
    .select({ pageId: outsideSends.pageId, number: versions.number, on: outsideSends.sentOn })
    .from(outsideSends)
    .innerJoin(versions, and(eq(versions.organisationId, outsideSends.organisationId), eq(versions.id, outsideSends.versionId)))
    .innerJoin(pages, and(eq(pages.organisationId, outsideSends.organisationId), eq(pages.id, outsideSends.pageId)))
    .where(and(inSpace, isNull(outsideSends.withdrawnAt)))
    .orderBy(desc(outsideSends.sentOn))
    .limit(PAGE_LIMITS.scan);
  const sends = [
    ...roomSends.map((s) => ({ pageId: s.pageId!, number: s.number!, at: s.at, how: "room" as const })),
    ...shareSends.map((s) => ({ pageId: s.pageId, number: s.number, at: s.at, how: s.kind as "email" | "link" })),
    ...outside.map((s) => ({ pageId: s.pageId, number: s.number, at: dayStart(s.on), how: "outside" as const })),
  ]
    // A page with a key only: `sent_versions`' reach. Another page's sends are its editors' (page_history's sent record).
    .filter((s) => s.pageId && page.get(s.pageId)?.key)
    .sort((a, b) => b.at.getTime() - a.at.getTime());
  const sendable = new Map<string, { versionId: string } | null>();
  const sentSources: OverviewSource[] = [];
  // The newest sends only: no more are written.
  for (const s of sends.slice(0, PAGE_LIMITS.timeline)) {
    const k = `${s.pageId}:${s.number}`;
    if (!sendable.has(k)) {
      const [v] = await db.select({ id: versions.id }).from(versions).where(and(eq(versions.pageId, s.pageId), eq(versions.number, s.number)));
      const d = v ? await deliverable(db, { organisationId: org, pageId: s.pageId }, { versionId: v.id }) : null;
      sendable.set(k, d?.ok ? { versionId: d.version.id } : null);
      if (!d?.ok) heldBack++;
    }
    const ok = sendable.get(k);
    if (!ok) continue;
    timeline.push({ at: s.at, what: "sent", how: s.how, cite: cite(s.pageId, s.number) });
    // Its newest send names it in Sources (the sends are newest first).
    if (!why.get(s.pageId)?.some((w) => w.what === "sent")) addWhy(s.pageId, "sent", s.at);
    if (!sentSources.some((x) => x.pageId === s.pageId)) {
      const p = page.get(s.pageId)!;
      sentSources.push({ pageId: s.pageId, title: p.title, kind: p.kind, versionId: ok.versionId, version: s.number, sent: true, is: "sent" });
    }
  }
  sources.push(...sentSources.slice(0, opts.broad ? PAGE_FIRST.sent : PAGE_LIMITS.sent));
  for (const s of sentSources.slice(0, PAGE_LIMITS.sent)) recent.add(s.pageId);

  // What changed: each page's newest version, never a call (those are above). The newest few are listed in Sources,
  // which so reads the same while nothing changes; of those, what changed since the page was last kept is read.
  const changed = await db
    .select({ pageId: versions.pageId, at: versions.createdAt })
    .from(versions)
    .innerJoin(pages, and(eq(pages.organisationId, versions.organisationId), eq(pages.id, versions.pageId)))
    .where(and(liveSource(org, space.id), or(isNull(pages.key), notLike(pages.key, "calls/%"))))
    .orderBy(desc(versions.createdAt))
    .limit(PAGE_LIMITS.scan);
  /** A page that is neither a call nor read as sent, at its latest version, with what kind of source it is; null where it may not go out or says nothing. */
  const other = async (pageId: string): Promise<OverviewSource | null> => {
    const d = await deliverable(db, { organisationId: org, pageId }, "latest");
    if (!d.ok) return null;
    const p = page.get(pageId)!;
    // A folder, or a page nobody has written in yet, is no source.
    if (p.kind === "doc" && !d.version.markdown?.trim()) return null;
    // Outside text in any of its versions: a person's later fix to a client's document leaves it theirs.
    const [outside] = await db
      .select({ source: untrustedSources.source })
      .from(untrustedSources)
      .innerJoin(versions, and(eq(versions.organisationId, untrustedSources.organisationId), eq(versions.id, untrustedSources.versionId)))
      .where(and(eq(untrustedSources.organisationId, org), eq(versions.pageId, pageId)))
      .limit(1);
    const is: SourceIs = outside ? "outside" : isPlan({ title: p.title, importKind: p.meta?.kind }, d.version.markdown) ? "plan" : p.kind === "file" ? "file" : "page";
    return { pageId, title: p.title, kind: p.kind, versionId: d.version.id, version: d.version.number, sent: false, is };
  };
  const listed: OverviewSource[] = [];
  const rest: string[] = [];
  for (const r of changed) {
    if (!page.has(r.pageId) || why.get(r.pageId)?.some((w) => w.what === "changed")) continue;
    addWhy(r.pageId, "changed", r.at);
    if (sources.some((s) => s.pageId === r.pageId)) continue;
    if (listed.length >= PAGE_LIMITS.changed) {
      rest.push(r.pageId);
      continue;
    }
    const source = await other(r.pageId);
    if (!source) continue;
    listed.push(source);
    recent.add(source.pageId);
    if (opts.broad || r.at > since) sources.push(source);
  }
  if (opts.broad) {
    // The first time: every other page too, newest first within its kind. A folder (a doc with no text) says nothing.
    // Pages the scan of recent versions did not reach (one busy page can fill it) follow, newest made first; at most
    // three times what is read are looked at, so a space of thousands of pages costs a first run no more.
    const seen = new Set([...sources.map((s) => s.pageId), ...listed.map((s) => s.pageId), ...rest]);
    const unscanned = [...page.values()].filter((p) => !seen.has(p.id) && !p.key?.startsWith("calls/")).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    const more: OverviewSource[] = [];
    for (const pageId of [...rest, ...unscanned.map((p) => p.id)].slice(0, PAGE_FIRST.pages * 3)) {
      const source = await other(pageId);
      if (source) more.push(source);
    }
    const ORDER: Record<SourceIs, number> = { call: 0, sent: 1, outside: 2, file: 3, page: 3, plan: 4 };
    const others = [...sources.filter((s) => s.is !== "call" && s.is !== "sent"), ...more].sort((a, b) => ORDER[a.is] - ORDER[b.is]);
    const first = sources.filter((s) => s.is === "call" || s.is === "sent");
    sources.length = 0;
    sources.push(...[...first, ...others].slice(0, PAGE_FIRST.pages));
  }

  timeline.sort((a, b) => b.at.getTime() - a.at.getTime());
  const sourceLines: SourceLine[] = [...sources, ...listed.filter((l) => !sources.includes(l))].map((s) => ({ cite: cite(s.pageId, s.version), why: why.get(s.pageId) ?? [], recent: recent.has(s.pageId) }));
  const heard = opts.heard ?? null;
  // The deal the brain heard move stands in only where its stage is shown, so Fennec is asked whose it is (H12 review 1).
  let dealId = await dealOf(db, org, space, opts.showStage ? heard : null);
  // Each deal asked of Fennec once a run, whether for the stage line or for Delivery.
  const asked = new Map<string, Promise<Looked<FennecDealAnswer>>>();
  const read = (o: string, d: string) => {
    if (!asked.has(d)) asked.set(d, (opts.readDeal ?? ((x: string, y: string) => readDeal(x, y)))(o, d));
    return asked.get(d)!;
  };
  const { stage, stageWhy } = !dealId ? { stage: null, stageWhy: "no-deal" as const } : opts.showStage ? await stageOf(org, dealId, space, read) : { stage: null, stageWhy: null };
  if (stageWhy === "elsewhere") dealId = null;
  // With the stage hidden, Delivery says no deal is won, whether or not the moment is on (H12 review 2).
  const delivery = !opts.showStage ? [] : await deliveryOf(db, org, space, heard, opts.shown ?? [], read);
  return {
    space: { id: space.id, slug: space.slug, name: space.name },
    companyId: space.fennecCompanyId,
    dealId,
    stage,
    stageWhy,
    delivery,
    timeline: timeline.slice(0, PAGE_LIMITS.timeline),
    sources,
    sourceLines,
    known: new Map([...page.values()].map((p) => [p.id, { title: p.title, kind: p.kind, why: why.get(p.id) ?? [] }])),
    firstPageAt: [...page.values()].reduce<Date | null>((min, p) => (!min || p.createdAt < min ? p.createdAt : min), null),
    heldBack,
    since,
    madeAt: now,
  };
}

type DealSpace = { id: string; type: { link: { recordType: string } | null } | null; linkedRecordId: string | null; fennecCompanyId: string | null };

/** The deal a space of a type linked to Fennec deals is for; null for any other space. */
const ownDeal = (space: DealSpace) => (space.type?.link?.recordType === "deal" ? space.linkedRecordId : null);

/**
 * The deal-stage moment's rows for a space (H12): the deal it is for, or the deals of the company it is linked to,
 * whose newest move came after `since` (the moment on in the space since then: nothing heard before, or while it was
 * off there, counts). Null where it is for neither.
 */
export function movesOf(org: string, space: DealSpace, since: Date | null = null) {
  const deal = ownDeal(space);
  const company = space.fennecCompanyId;
  if (!deal && !company) return null;
  return and(
    eq(brainDealMoves.organisationId, org),
    or(deal ? eq(brainDealMoves.dealId, deal) : undefined, company ? eq(brainDealMoves.companyId, company) : undefined),
    since ? gt(brainDealMoves.occurredAt, since) : undefined,
  )!;
}

/**
 * The space's deal: its own (a type linked to Fennec deals), else the one its newest call was filed with, else, while
 * the deal-stage moment is on (on since `heard`), the one the brain last heard move.
 */
async function dealOf(db: DbOrTx, org: string, space: DealSpace, heard: Date | null): Promise<string | null> {
  let dealId = ownDeal(space);
  if (!dealId) {
    const [row] = await db
      .select({ dealId: brainCallPages.dealId })
      .from(brainCallPages)
      .where(and(eq(brainCallPages.organisationId, org), eq(brainCallPages.spaceId, space.id), isNotNull(brainCallPages.dealId)))
      .orderBy(desc(brainCallPages.updatedAt))
      .limit(1);
    dealId = row?.dealId ?? null;
  }
  const moves = heard && !dealId ? movesOf(org, space, heard) : null;
  if (moves) dealId = (await db.select({ dealId: brainDealMoves.dealId }).from(brainDealMoves).where(moves).orderBy(desc(brainDealMoves.occurredAt), desc(brainDealMoves.eventId)).limit(1))[0]?.dealId ?? null;
  return dealId;
}

/**
 * The space's won deals (H12): the deals its Delivery section already names (`shown`, the brain's own lines), and,
 * while the moment is on (`heard`), the deals the brain heard move for it, those it last heard won first; at most
 * `PAGE_LIMITS.deals`, each asked of Fennec now. Kept where Fennec says it is won and still this space's (its company,
 * or the deal a deal's space is for), with the day Fennec says it was won (an older Fennec says none: then the time of
 * the move the brain last heard, where that move was into a won stage). So a won line the brain wrote is checked again
 * whether or not the moment is on, and only the moment adds one. Null when Fennec could not be asked: the section is
 * then left as it is, never emptied by an outage.
 */
async function deliveryOf(db: DbOrTx, org: string, space: DealSpace, heard: Date | null, shown: string[], read: (o: string, d: string) => Promise<Looked<FennecDealAnswer>>): Promise<Won[] | null> {
  const moves = movesOf(org, space, heard);
  const heardRows = heard && moves
    ? await db
        .select({ dealId: brainDealMoves.dealId })
        .from(brainDealMoves)
        .where(moves)
        .orderBy(sql`(${brainDealMoves.status} = 'won') DESC`, desc(brainDealMoves.occurredAt), desc(brainDealMoves.dealId))
        .limit(PAGE_LIMITS.deals)
    : [];
  const ids = [...new Set([...shown, ...heardRows.map((r) => r.dealId)])].slice(0, PAGE_LIMITS.deals);
  if (!ids.length) return [];
  const kept = new Map((await db.select({ dealId: brainDealMoves.dealId, status: brainDealMoves.status, occurredAt: brainDealMoves.occurredAt }).from(brainDealMoves).where(and(eq(brainDealMoves.organisationId, org), inArray(brainDealMoves.dealId, ids)))).map((r) => [r.dealId, r] as const));
  const out: Won[] = [];
  for (const id of ids) {
    const r = kept.get(id);
    const got = await read(org, id);
    if (!got.ok) return null;
    if (!got.answer.found || got.answer.deal.status !== "won") continue;
    const deal = got.answer.deal;
    if (deal.id !== ownDeal(space) && deal.company?.id !== space.fennecCompanyId) continue;
    out.push({ deal: { id: deal.id, title: deal.title }, wonAt: deal.wonAt ? new Date(deal.wonAt) : r?.status === "won" ? r.occurredAt : null });
  }
  return out.sort((a, b) => (b.wonAt?.getTime() ?? 0) - (a.wonAt?.getTime() ?? 0) || a.deal.id.localeCompare(b.deal.id));
}

/**
 * The deal's stage in Fennec, asked only where an admin chose to show it, and only while it is still this space's: the
 * deal a deal's space is for, else one Fennec files under the space's company now. A deal found through a call or a
 * move that Fennec has since put under another company is `elsewhere` (H12 review 1): its name and stage are that
 * company's readers', never this page's.
 */
async function stageOf(org: string, dealId: string, space: DealSpace, read: (o: string, d: string) => Promise<Looked<FennecDealAnswer>>): Promise<{ stage: Stage | null; stageWhy: OverviewFacts["stageWhy"] }> {
  const got = await read(org, dealId);
  if (!got.ok) return { stage: null, stageWhy: got.why };
  if (!got.answer.found) return { stage: null, stageWhy: "not-found" };
  const deal = got.answer.deal;
  if (deal.id !== ownDeal(space) && (!space.fennecCompanyId || deal.company?.id !== space.fennecCompanyId)) return { stage: null, stageWhy: "elsewhere" };
  return { stage: { deal: { id: deal.id, title: deal.title }, stage: deal.stage, status: deal.status }, stageWhy: null };
}
