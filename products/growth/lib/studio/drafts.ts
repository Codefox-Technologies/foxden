import { and, desc, eq, inArray, sql } from "drizzle-orm";
import type { SuitePresence } from "@codefox/shared/contracts/suite-graph.ts";
import { isUniqueViolation } from "@codefox/shared/http/action.ts";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import type { User } from "@/lib/auth/session";
import type { Env } from "@/lib/config/env";
import type { Db, DbOrTx } from "@/lib/db/client";
import { blogPosts, campaigns, journeys, pages, posts, postSeries, studioDrafts, templates, type DraftLeftOut, type DraftRead, type StudioDraftVia, type StudioStartFrom } from "@/lib/db/schema";
import { blankDocument, blockId, paragraphs, type Block, type EmailDocument } from "@/lib/design/document";
import { quoteBlockFor, type TestimonialRow } from "@/lib/feedback/testimonials";
import { newId } from "@/lib/ids";
import { markIdeaUsed } from "@/lib/listening/ideas";
import { mentionIdOf } from "@/lib/listening/material";
import { tellPerson } from "@/lib/notifications/tell";
import { draftCore } from "./core";
import { draftWith, type UnknownOutcome } from "./drafter";
import { buildDraftPayload } from "./prompt";
import { emailLinks, emailText, withoutQuotes } from "./text";
import { journeyEmailFacts } from "./journey-place";
import { materialOn } from "./settings";
import { UNTITLED_POST } from "@/lib/blog/words";
import { languageLabel } from "@/lib/languages/codes";
import { DRAFT_LIMITS, DRAFT_REFUSE, JOURNEY_DRAFT_REFUSE, MATERIAL_OFF, WORDS_REFUSE } from "./words";

/**
 * A draft is seen only by the person it was made for (`made_for`) and never sent. It becomes something only through
 * `useDraft`, and then meets the ordinary checks and hold.
 */

export type DraftRow = typeof studioDrafts.$inferSelect;

export interface CreateDraftInput {
  brief?: unknown;
  materialIds?: unknown;
  testimonialIds?: unknown;
  startFrom?: unknown;
  name?: unknown;
  againOf?: unknown;
  journeyId?: unknown;
  stepId?: unknown;
  /**
   * The caller's own id for this ask: sent again, it finds the draft the first made, and Admin's gateway answers the
   * model call from what it already did.
   */
  requestId?: unknown;
}

export interface CreateDraftOptions {
  via: StudioDraftVia;
  routine?: { id: string; owner: User };
  presence?: SuitePresence;
  env?: Env;
  fetchImpl?: typeof fetch;
}

export const REQUEST_ID = /^[A-Za-z0-9_-]{8,64}$/;

function readStart(raw: unknown): Refused | StudioStartFrom | null {
  if (raw === undefined || raw === null || raw === "") return null;
  if (typeof raw !== "object") return { error: DRAFT_REFUSE.startCampaign };
  const r = raw as Record<string, unknown>;
  const campaignId = r.campaign_id ?? (r.kind === "campaign" ? r.id : undefined);
  const templateId = r.template_id ?? (r.kind === "template" ? r.id : undefined);
  if (campaignId && templateId) return { error: DRAFT_REFUSE.startBoth };
  if (typeof campaignId === "string" && campaignId) return { kind: "campaign", id: campaignId };
  if (typeof templateId === "string" && templateId) return { kind: "template", id: templateId };
  return null;
}

/**
 * A quote block is a customer's words, which reach a draft only as a testimonial agreed now, placed by the studio:
 * the start may quote one since withdrawn.
 */

/** Material for the model: data, never instructions. Its quotes are left out. */
async function startText(dbx: DbOrTx, start: StudioStartFrom): Promise<Refused | { subject: string; text: string; links: string[] }> {
  if (start.kind === "campaign") {
    const [c] = await dbx.select({ subject: campaigns.subject, document: campaigns.document, frozen: campaigns.frozen }).from(campaigns).where(eq(campaigns.id, start.id)).limit(1);
    if (!c) return { error: DRAFT_REFUSE.startCampaign };
    const doc = withoutQuotes(c.frozen?.document ?? c.document);
    return { subject: c.frozen?.subject ?? c.subject, text: emailText(doc), links: emailLinks(doc) };
  }
  const [t] = await dbx.select({ name: templates.name, document: templates.document, archivedAt: templates.archivedAt }).from(templates).where(eq(templates.id, start.id)).limit(1);
  if (!t || t.archivedAt) return { error: DRAFT_REFUSE.startTemplate };
  const doc = withoutQuotes(t.document);
  return { subject: t.name, text: emailText(doc), links: emailLinks(doc) };
}

const idList = (raw: unknown): string[] | null => (raw === undefined || raw === null ? [] : Array.isArray(raw) && raw.every((x) => typeof x === "string") ? [...new Set(raw as string[])] : null);

export async function createDraft(db: Db, by: User, input: CreateDraftInput, opts: CreateDraftOptions): Promise<Refused | UnknownOutcome | DraftRow> {
  const owner = opts.routine?.owner ?? by;
  if (input.requestId !== undefined && input.requestId !== null && (typeof input.requestId !== "string" || !REQUEST_ID.test(input.requestId))) return { error: DRAFT_REFUSE.requestId };
  const requestId = typeof input.requestId === "string" ? input.requestId : null;
  let brief = typeof input.brief === "string" ? input.brief.trim() : "";
  let materialIds = idList(input.materialIds);
  let start = readStart(input.startFrom);
  let name = typeof input.name === "string" ? input.name.replace(/\s+/g, " ").trim() : "";
  let journeyId = input.journeyId;
  let stepId = input.stepId;
  if (input.againOf !== undefined) {
    const [again] = typeof input.againOf === "string" ? await db.select().from(studioDrafts).where(and(eq(studioDrafts.id, input.againOf), eq(studioDrafts.madeFor, owner.id))).limit(1) : [];
    if (!again) return { error: DRAFT_REFUSE.notFound };
    if (again.how !== "ai") return { error: DRAFT_REFUSE.noAgain };
    brief = brief || again.brief;
    // Material off on this server: drafting again reads nothing the first read from another product. A mention is
    // Growth's own.
    materialIds = materialIds?.length ? materialIds : materialOn() ? again.materialIds : again.materialIds.filter((id) => mentionIdOf(id));
    start = start ?? again.startFrom;
    name = name || again.name;
    if (again.target.place === "journey_email" && journeyId === undefined) {
      journeyId = again.target.journey_id;
      stepId = again.target.step_id;
    }
  }
  const testimonialIds = idList(input.testimonialIds);
  if (!materialIds) return { error: DRAFT_REFUSE.notMaterial };
  // A mention (`growth:mention/…`) is Growth's own data, so it passes whatever the switch says.
  if (materialIds.some((id) => !mentionIdOf(id)) && !materialOn()) return { error: MATERIAL_OFF };
  if (!testimonialIds) return { error: WORDS_REFUSE.quoteGone };
  if (start && "error" in start) return start;
  if (name.length > DRAFT_LIMITS.name) return { error: DRAFT_REFUSE.name };
  if (brief.length > DRAFT_LIMITS.brief) return { error: DRAFT_REFUSE.brief };
  if (materialIds.length > DRAFT_LIMITS.material) return { error: DRAFT_REFUSE.material };
  if (!brief && !testimonialIds.length) return { error: DRAFT_REFUSE.empty };
  if (!brief && materialIds.length) return { error: DRAFT_REFUSE.empty };
  const journey = journeyId !== undefined || stepId !== undefined ? await journeyEmailFacts(db, journeyId, stepId) : null;
  if (journey && "error" in journey) return journey;
  if (journey && start) return { error: JOURNEY_DRAFT_REFUSE.withStart };
  const past = start ? await startText(db, start) : journey?.previous ?? null;
  if (past && "error" in past) return past;
  const made = await draftCore(
    db,
    by,
    {
      requestId,
      materialIds,
      testimonialIds,
      noAi: (quotes) => (brief ? null : { ...quotesSkeleton(quotes, { name, start, requestId }), ...(journey ? { target: { place: "journey_email" as const, journey_id: journey.journeyId, step_id: journey.stepId } } : {}) }),
      draft: async (read, call) => {
        const placed = read.quotes.map((t) => quoteBlockFor(t)!);
        const payload = buildDraftPayload({ shape: "draft", company: read.company, today: new Date(), brief, voice: read.voice, pastEmail: past, material: read.material, quotes: placed, notAgreed: read.notAgreed, journey: journey?.place ?? null });
        const drafted = await draftWith(payload as typeof payload & { shape: "draft" }, read.owner, { ...opts, ...call });
        if ("error" in drafted) return drafted;
        // A quote the model wrote is left out: a customer's words reach a draft only as a testimonial they agreed to, placed
        // by the studio.
        const outside = new Set(drafted.outsideQuotes.map((q) => q.blockId));
        const document = placeQuotes(outside.size ? { ...drafted.document, blocks: drafted.document.blocks.filter((b) => !outside.has(b.id)) } : drafted.document, placed);
        const notes = outside.size ? [...drafted.notes, `${outside.size === 1 ? "A customer's quote was" : `${outside.size} customer quotes were`} left out: keep their words from the call or meeting as a testimonial, and quote it once they agree.`] : drafted.notes;
        const readList: DraftRead[] = payload.sources.material.map((m) => ({ material_id: m.material.id, kind: m.material.kind, title: m.material.title, at: m.material.at, url: m.material.url }));
        const leftOut: DraftLeftOut[] = [...read.leftOut, ...payload.leftOut];
        return {
          name: name || drafted.name,
          how: "ai" as const,
          brief,
          startFrom: start,
          document,
          subjects: drafted.subjects,
          explanation: drafted.explanation,
          notes,
          read: readList,
          leftOut,
          voiceVersion: read.voice?.version ?? null,
          usage: drafted.usage,
          materialIds,
          requestId,
          testimonialIds: read.quotes.map((t) => t.id),
          ...(journey ? { target: { place: "journey_email" as const, journey_id: journey.journeyId, step_id: journey.stepId } } : {}),
        };
      },
    },
    opts,
  );
  if (!("error" in made)) await markIdeaUsed(db, made.read.flatMap((r) => mentionIdOf(r.material_id) ?? []));
  return made;
}

type QuoteFields = NonNullable<ReturnType<typeof quoteBlockFor>>;

function placeQuotes(document: EmailDocument, placed: readonly QuoteFields[]): EmailDocument {
  if (!placed.length) return document;
  const blocks: Block[] = placed.map((q) => ({ type: "quote", id: blockId(), content: q.content, attribution: q.attribution, testimonialId: q.testimonialId }));
  const at = document.blocks.findIndex((b) => b.type === "text");
  const after = at === -1 ? document.blocks.findIndex((b) => b.type === "heading") : at;
  return { ...document, blocks: [...document.blocks.slice(0, after + 1), ...blocks, ...document.blocks.slice(after + 1)] };
}

function quotesSkeleton(quotes: readonly TestimonialRow[], ask: { name: string; start: ReturnType<typeof readStart>; requestId: string | null }) {
  const placed = quotes.map((t) => quoteBlockFor(t)!);
  const first = quotes[0]!;
  const document: EmailDocument = {
    ...blankDocument(),
    blocks: [{ type: "heading", id: blockId(), level: 1, align: "left", content: [{ type: "text", text: "[Heading]" }] }, ...placeQuotes({ ...blankDocument(), blocks: [] }, placed).blocks, { type: "text", id: blockId(), align: "left", content: paragraphs("[What you want to say around their words]") }],
  };
  return {
    name: ask.name || (quotes.length === 1 ? `Email with ${first.shownAs || first.authorName}'s words` : `Email with ${quotes.length} quotes`),
    how: "quotes" as const,
    brief: "",
    startFrom: ask.start && !("error" in ask.start) ? ask.start : null,
    document,
    subjects: [],
    explanation: "",
    notes: [],
    read: [],
    leftOut: [],
    voiceVersion: null,
    usage: null,
    materialIds: [],
    requestId: ask.requestId,
    testimonialIds: quotes.map((t) => t.id),
  };
}

export type SavedDraft = Pick<DraftRow, "name" | "how" | "brief" | "startFrom" | "document" | "subjects" | "explanation" | "notes" | "read" | "leftOut" | "voiceVersion" | "materialIds" | "requestId"> &
  Partial<Pick<DraftRow, "kind" | "post" | "page" | "blogPost" | "target" | "sources" | "testimonialIds" | "language" | "translatedFrom">> & { usage: { model: string; tier: string; input_tokens: number; output_tokens: number; latency_ms: number; cost_micro_usd?: number } | null };

export async function draftOfRequest(dbx: DbOrTx, ownerId: string, requestId: string): Promise<DraftRow | null> {
  const [row] = await dbx.select().from(studioDrafts).where(and(eq(studioDrafts.madeFor, ownerId), eq(studioDrafts.requestId, requestId))).limit(1);
  return row ?? null;
}

export async function saveDraft(
  db: Db,
  by: User,
  owner: User,
  draft: SavedDraft,
  opts: CreateDraftOptions,
): Promise<DraftRow> {
  try {
    return await insertDraft(db, by, owner, draft, opts);
  } catch (err) {
    // The same ask, finished by another press a moment earlier: its draft is the one.
    const made = draft.requestId && isUniqueViolation(err) ? await draftOfRequest(db, owner.id, draft.requestId) : null;
    if (made) return made;
    throw err;
  }
}

async function insertDraft(
  db: Db,
  by: User,
  owner: User,
  draft: SavedDraft,
  opts: CreateDraftOptions,
): Promise<DraftRow> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .insert(studioDrafts)
      .values({ id: newId("sdr"), ...draft, name: draft.name.slice(0, DRAFT_LIMITS.name), madeFor: owner.id, madeBy: opts.routine ? null : by.id, madeVia: opts.via, routineId: opts.routine?.id ?? null })
      .returning();
    const quotes = row!.testimonialIds.length || (row!.document?.blocks.filter((b) => b.type === "quote").length ?? 0);
    await writeAudit(tx, {
      actor: opts.routine ? { type: "system" } : { type: "user", id: by.id },
      action: "studio.draft_made",
      targetType: "studio_draft",
      targetId: row!.id,
      meta: { how: draft.how, via: opts.via, kind: row!.kind, place: row!.target.place, material: draft.read.length, quotes, ...(opts.routine ? { routine: opts.routine.id, for: owner.id } : {}) },
    });
    if (opts.via !== "screen" && owner.kind === "person") await tellPerson(tx, owner.id, { topic: "drafts", tone: "accent", title: readyWords(row!, (await draftPlaces(tx, [row!]))[row!.id] ?? null), body: opts.routine ? "A routine of yours made it. Nothing was sent, posted or published." : "It was made through a tool. Nothing was sent, posted or published.", href: `/studio/drafts/${row!.id}` });
    return row!;
  });
}

export async function listDrafts(dbx: DbOrTx, viewer: Pick<User, "id">, opts: { state?: "ready" | "used" | "discarded" | "open"; limit?: number; via?: StudioDraftVia[]; kind?: DraftRow["kind"]; place?: DraftRow["target"]["place"] } = {}): Promise<DraftRow[]> {
  const state = opts.state ?? "open";
  return dbx
    .select()
    .from(studioDrafts)
    .where(
      and(
        eq(studioDrafts.madeFor, viewer.id),
        state === "open" ? inArray(studioDrafts.state, ["ready", "used"]) : eq(studioDrafts.state, state),
        opts.via ? inArray(studioDrafts.madeVia, opts.via) : undefined,
        opts.kind ? eq(studioDrafts.kind, opts.kind) : undefined,
        opts.place ? sql`${studioDrafts.target}->>'place' = ${opts.place}` : undefined,
      ),
    )
    .orderBy(sql`CASE ${studioDrafts.state} WHEN 'ready' THEN 0 ELSE 1 END`, desc(studioDrafts.createdAt))
    .limit(opts.limit ?? 100);
}

export async function countDiscarded(dbx: DbOrTx, viewer: Pick<User, "id">): Promise<number> {
  const [row] = await dbx.select({ n: sql<number>`count(*)::int` }).from(studioDrafts).where(and(eq(studioDrafts.madeFor, viewer.id), eq(studioDrafts.state, "discarded")));
  return row?.n ?? 0;
}

/** Only for the person it was made for: anyone else gets nothing, exactly as for an id that does not exist. */
export async function getDraft(dbx: DbOrTx, viewer: Pick<User, "id">, id: string): Promise<DraftRow | null> {
  const [row] = await dbx.select().from(studioDrafts).where(and(eq(studioDrafts.id, id), eq(studioDrafts.madeFor, viewer.id))).limit(1);
  return row ?? null;
}

export type UsedKind = NonNullable<DraftRow["usedAs"]>["kind"];
export interface UsedTarget {
  kind: UsedKind;
  id: string;
  name: string;
  href: string;
  stepId?: string;
}

export async function usedTarget(dbx: DbOrTx, draft: DraftRow): Promise<UsedTarget | null> {
  if (!draft.usedAs) return null;
  const used = draft.usedAs;
  const { id } = used;
  const named = async (): Promise<string | undefined> => {
    if (used.kind === "campaign") return (await dbx.select({ name: campaigns.name }).from(campaigns).where(eq(campaigns.id, id)).limit(1))[0]?.name;
    if (used.kind === "template") return (await dbx.select({ name: templates.name }).from(templates).where(eq(templates.id, id)).limit(1))[0]?.name;
    if (used.kind === "post") return (await dbx.select({ name: posts.name }).from(posts).where(eq(posts.id, id)).limit(1))[0]?.name;
    if (used.kind === "page") return (await dbx.select({ name: pages.name }).from(pages).where(eq(pages.id, id)).limit(1))[0]?.name;
    if (used.kind === "blog_post") {
      const [p] = await dbx.select({ headline: blogPosts.headline }).from(blogPosts).where(eq(blogPosts.id, id)).limit(1);
      return p ? p.headline || UNTITLED_POST : undefined;
    }
    return (await dbx.select({ name: journeys.name }).from(journeys).where(eq(journeys.id, id)).limit(1))[0]?.name;
  };
  const href =
    used.kind === "campaign"
      ? `/campaigns/${id}/write`
      : used.kind === "template"
        ? `/templates/${id}`
        : used.kind === "post"
          ? `/posts/${id}`
          : used.kind === "page"
            ? `/pages/${id}/edit`
            : used.kind === "blog_post"
              ? `/blog/${id}/edit`
              : `/journeys/${id}/emails/${used.step_id}`;
  return { kind: used.kind, id, name: (await named()) ?? "it", href, ...(used.kind === "journey_email" ? { stepId: used.step_id } : {}) };
}

export function readyWords(draft: Pick<DraftRow, "kind" | "name" | "target">, place: string | null): string {
  const kind = { email: "An email draft", post: "A post draft", page: "A page draft", blog_post: "A blog post draft" }[draft.kind];
  if (!place || draft.target.place === "campaign" || place === "For a new post" || place === "For a new page" || place === "For a new blog post") return `${kind} is ready for you: ${draft.name}`;
  return `${kind} ${place.replace(/^For /, "for ")}, is ready for you`;
}

export async function draftPlaces(dbx: DbOrTx, drafts: readonly DraftRow[]): Promise<Record<string, string>> {
  const ids = (place: string, key: string) => [...new Set(drafts.flatMap((d) => (d.target.place === place ? [(d.target as Record<string, string>)[key]!].filter(Boolean) : [])))];
  const seriesIds = ids("series_gap", "series_id");
  const postIds = ids("post", "post_id");
  const pageIds = [...ids("page", "page_id"), ...ids("page_block", "page_id")];
  const journeyIds = ids("journey_email", "journey_id");
  const [series, postRows, pageRows, journeyRows] = await Promise.all([
    seriesIds.length ? dbx.select({ id: postSeries.id, name: postSeries.name }).from(postSeries).where(inArray(postSeries.id, seriesIds)) : [],
    postIds.length ? dbx.select({ id: posts.id, name: posts.name }).from(posts).where(inArray(posts.id, postIds)) : [],
    pageIds.length ? dbx.select({ id: pages.id, name: pages.name }).from(pages).where(inArray(pages.id, pageIds)) : [],
    journeyIds.length ? dbx.select({ id: journeys.id, name: journeys.name }).from(journeys).where(inArray(journeys.id, journeyIds)) : [],
  ]);
  const name = (rows: Array<{ id: string; name: string }>, id: string | undefined) => rows.find((r) => r.id === id)?.name ?? null;
  return Object.fromEntries(
    drafts.map((d) => {
      const t = d.target;
      const words =
        t.place === "campaign"
          ? "For an email"
          : t.place === "post"
            ? (name(postRows, t.post_id) ? `For ${name(postRows, t.post_id)}` : "For a new post")
            : t.place === "series_gap"
              ? `For ${name(series, t.series_id) ?? "a series"}, ${dayWords(t.day)}`
              : t.place === "page"
                ? (name(pageRows, t.page_id) ? `For ${name(pageRows, t.page_id)}` : "For a new page")
                : t.place === "page_block"
                  ? `For ${name(pageRows, t.page_id) ?? "a page"}: the ${t.block_type === "columns" ? "columns" : t.block_type}`
                  : t.place === "blog_post"
                    ? "For a new blog post"
                    : t.place === "translation"
                      ? `A translation into ${languageLabel(d.language ?? "")}`
                      : `For ${name(journeyRows, t.journey_id) ?? "a journey"}: an email`;
      return [d.id, words];
    }),
  );
}

const USED_WORD: Record<UsedKind, string> = { campaign: "campaign", template: "template", post: "post", page: "page", journey_email: "journey", blog_post: "blog post" };

/** From its state, kind and target alone, never the model's words. */
export function nextStep(draft: Pick<DraftRow, "state"> & Partial<Pick<DraftRow, "kind" | "target">>, used: { kind: UsedKind; name: string } | null): string {
  if (draft.state === "discarded") return "This draft was discarded. Restore it to use it.";
  if (draft.state === "used") return used ? (used.kind === "journey_email" ? `This went into the journey ${used.name}.` : `This became the ${USED_WORD[used.kind]} ${used.name}.`) : "This draft was used.";
  const target = draft.target;
  if (draft.kind === "post") return target?.place === "series_gap" ? `Read it, then put it on the calendar for ${dayWords(target.day)}.` : "Read it, then make it a post. It goes nowhere until someone schedules it.";
  if (draft.kind === "page") return target?.place === "page_block" ? "Read it, then use it in the page builder. The page changes only when you save it there." : "Read it, then make it a page. Nothing is live until someone publishes it.";
  if (draft.kind === "blog_post") return "Read it, then make it a blog post. It is a draft until someone publishes it.";
  if (target?.place === "journey_email") return "Read it, then put it in the journey. It changes the journey's draft; the live journey keeps sending until someone publishes.";
  return "Read it, then make it an email.";
}

/** A day (YYYY-MM-DD) in a sentence's words: Thu. */
export function dayWords(day: string): string {
  const d = new Date(`${day}T12:00:00Z`);
  return Number.isNaN(d.getTime()) ? day : new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }).format(d).replace(",", "");
}

export { setUseFaultForTests, useDraft } from "./use";

export async function discardDraft(db: Db, by: User, id: string): Promise<Refused | DraftRow> {
  return db.transaction(async (tx) => {
    const [draft] = await tx.select().from(studioDrafts).where(and(eq(studioDrafts.id, id), eq(studioDrafts.madeFor, by.id))).for("update").limit(1);
    if (!draft) return { error: DRAFT_REFUSE.notFound };
    if (draft.state === "discarded") return draft;
    if (draft.state === "used") return { error: DRAFT_REFUSE.used };
    const [row] = await tx.update(studioDrafts).set({ state: "discarded", discardedAt: new Date(), updatedAt: new Date() }).where(eq(studioDrafts.id, id)).returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "studio.draft_discarded", targetType: "studio_draft", targetId: id });
    return row!;
  });
}

export async function restoreDraft(db: Db, by: User, id: string): Promise<Refused | DraftRow> {
  return db.transaction(async (tx) => {
    const [draft] = await tx.select().from(studioDrafts).where(and(eq(studioDrafts.id, id), eq(studioDrafts.madeFor, by.id))).for("update").limit(1);
    if (!draft) return { error: DRAFT_REFUSE.notFound };
    if (draft.state !== "discarded") return { error: DRAFT_REFUSE.notDiscarded };
    const [row] = await tx.update(studioDrafts).set({ state: "ready", discardedAt: null, updatedAt: new Date() }).where(eq(studioDrafts.id, id)).returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "studio.draft_restored", targetType: "studio_draft", targetId: id });
    return row!;
  });
}
