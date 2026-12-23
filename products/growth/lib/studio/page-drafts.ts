import { and, eq, sql } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import type { User } from "@/lib/auth/session";
import type { Db } from "@/lib/db/client";
import { forms, studioDrafts, type DraftRead, type StudioDraftTarget } from "@/lib/db/schema";
import { testimonialUse } from "@/lib/feedback/testimonials";
import { checkPage, pageSettings, quoteFieldsOf, type PageBlock } from "@/lib/pages/document";
import { getPage, pageView } from "@/lib/pages/pages";
import { starterOf } from "@/lib/pages/starters";
import { draftCore, type CoreOptions } from "./core";
import { draftBlockWith, draftPageWith, type UnknownOutcome } from "./drafter";
import { REQUEST_ID, type DraftRow } from "./drafts";
import { pageWordsOf } from "./guard";
import { buildDraftPayload } from "./prompt";
import { materialOn } from "./settings";
import { livePageAddresses, pageWordsWithoutQuotes, parseSourceId, readSource } from "./sources";
import { DRAFT_LIMITS, DRAFT_REFUSE, MATERIAL_OFF, PAGE_DRAFT_REFUSE, SOURCE_REFUSE, WORDS_REFUSE, type PictureShape } from "./words";

/**
 * Kept for its person, never published. The form and customers' agreed words are placed by code; a block keeps
 * everything of the page's block but its words.
 */
export interface CreatePageDraftInput {
  brief?: unknown;
  materialIds?: unknown;
  sourceId?: unknown;
  testimonialIds?: unknown;
  formId?: unknown;
  shapeLike?: unknown;
  pageId?: unknown;
  blockId?: unknown;
  /** The page as it is open in the builder, unsaved changes and all (never a tool's), read through the page's own rules. */
  currentDocument?: unknown;
  againOf?: unknown;
  name?: unknown;
  requestId?: unknown;
}

const DRAFTABLE = ["hero", "heading", "text", "columns", "button"] as const;
const idList = (raw: unknown): string[] | null => (raw === undefined || raw === null ? [] : Array.isArray(raw) && raw.every((x) => typeof x === "string") ? [...new Set(raw as string[])] : null);
const str = (raw: unknown) => (typeof raw === "string" ? raw.trim() : "");

const blockWords = (b: PageBlock) => pageWordsOf({ blocks: [b] }).join(" ");

export async function createPageDraft(db: Db, by: User, input: CreatePageDraftInput, opts: CoreOptions): Promise<Refused | UnknownOutcome | DraftRow> {
  const owner = opts.routine?.owner ?? by;
  if (input.requestId !== undefined && input.requestId !== null && (typeof input.requestId !== "string" || !REQUEST_ID.test(input.requestId))) return { error: DRAFT_REFUSE.requestId };
  const requestId = typeof input.requestId === "string" ? input.requestId : null;
  let brief = str(input.brief);
  let materialIds = idList(input.materialIds);
  let sourceId = str(input.sourceId) || null;
  let testimonialIds = idList(input.testimonialIds);
  let formId = str(input.formId) || null;
  let shapeLike = input.shapeLike;
  let pageId = str(input.pageId) || null;
  let blockId = str(input.blockId) || null;
  let name = typeof input.name === "string" ? input.name.replace(/\s+/g, " ").trim() : "";
  if (input.againOf !== undefined) {
    const [again] =
      typeof input.againOf === "string"
        ? await db
            .select()
            .from(studioDrafts)
            .where(and(eq(studioDrafts.id, input.againOf), eq(studioDrafts.madeFor, owner.id)))
            .limit(1)
        : [];
    if (!again || again.kind !== "page" || !again.page) return { error: DRAFT_REFUSE.notFound };
    brief = brief || again.brief;
    materialIds = materialIds?.length ? materialIds : materialOn() ? again.materialIds : [];
    sourceId = sourceId ?? again.sources[0]?.id ?? null;
    testimonialIds = testimonialIds?.length ? testimonialIds : again.testimonialIds;
    formId = formId ?? again.page.form_id;
    if (again.target.place === "page_block") {
      pageId = pageId ?? again.target.page_id;
      blockId = blockId ?? again.target.block_id;
    }
    name = name || again.name;
  }
  if (!materialIds) return { error: DRAFT_REFUSE.notMaterial };
  if (materialIds.length && !materialOn()) return { error: MATERIAL_OFF };
  if (materialIds.length > DRAFT_LIMITS.material) return { error: DRAFT_REFUSE.material };
  if (!testimonialIds) return { error: WORDS_REFUSE.quoteGone };
  if (testimonialIds.length > 3) return { error: WORDS_REFUSE.tooMany };
  if (Array.isArray(input.sourceId)) return { error: SOURCE_REFUSE.one };
  if (sourceId && !parseSourceId(sourceId)) return { error: SOURCE_REFUSE.notSource };
  if (name.length > DRAFT_LIMITS.name) return { error: DRAFT_REFUSE.name };

  type Draftable = Extract<PageBlock, { type: (typeof DRAFTABLE)[number] }>;
  let block: Draftable | null = null;
  let pageWords = "";
  let pageLinks: string[] = [];
  if (blockId || pageId) {
    if (!pageId || !blockId) return { error: PAGE_DRAFT_REFUSE.noBlock };
    const page = await getPage(db, pageId);
    if (!page || page.archivedAt) return { error: PAGE_DRAFT_REFUSE.noPage };
    let draftDoc = page.draft;
    if (input.currentDocument !== undefined) {
      const open = checkPage(input.currentDocument).document;
      if (!open) return { error: PAGE_DRAFT_REFUSE.unsaved };
      draftDoc = open;
    }
    const found = draftDoc.blocks.find((b) => b.id === blockId);
    if (!found) return { error: PAGE_DRAFT_REFUSE.noBlock };
    if (!(DRAFTABLE as readonly string[]).includes(found.type)) return { error: PAGE_DRAFT_REFUSE.blockType };
    if (testimonialIds.length) return { error: PAGE_DRAFT_REFUSE.blockQuotes };
    if (!brief) return { error: PAGE_DRAFT_REFUSE.blockBrief };
    if (brief.length > 500) return { error: PAGE_DRAFT_REFUSE.blockBriefLong };
    block = found as Draftable;
    // The page's other blocks are its own words, trusted for links and figures (quotes left out).
    const others = {
      ...draftDoc,
      blocks: draftDoc.blocks.filter((b) => b.id !== blockId),
    };
    pageWords = pageWordsWithoutQuotes(others).slice(0, 12_000);
    pageLinks = draftDoc.blocks.flatMap((b) => (b.type === "button" && /^https:/i.test(b.href) ? [b.href] : b.type === "hero" && /^https:/i.test(b.button.href) ? [b.button.href] : []));
  } else {
    if (!brief) return { error: PAGE_DRAFT_REFUSE.brief };
    if (brief.length > 2000) return { error: PAGE_DRAFT_REFUSE.briefLong };
  }

  // A live sign-up form of the app's own: not a Pampas form's destination, never an archived one.
  if (formId) {
    if (block) return { error: PAGE_DRAFT_REFUSE.form };
    const [f] = await db.select({ id: forms.id, kind: forms.kind, archivedAt: forms.archivedAt }).from(forms).where(eq(forms.id, formId)).limit(1);
    if (!f || f.archivedAt || f.kind !== "growth") return { error: PAGE_DRAFT_REFUSE.form };
  }
  let shape: { title: string; text: string } | null = null;
  if (shapeLike !== undefined && shapeLike !== null && shapeLike !== "") {
    const s = shapeLike as { starter?: unknown; page_id?: unknown };
    const starter = typeof s === "object" && typeof s.starter === "string" ? starterOf(s.starter) : null;
    if (starter)
      shape = {
        title: starter.name,
        text: pageWordsWithoutQuotes(starter.document({ formId: formId ?? "" })),
      };
    else if (typeof s === "object" && typeof s.page_id === "string") {
      const v = await pageView(db, s.page_id);
      if (!v || v.page.archivedAt) return { error: PAGE_DRAFT_REFUSE.shape };
      shape = {
        title: v.page.name,
        text: pageWordsWithoutQuotes(v.page.draft),
      };
    } else return { error: PAGE_DRAFT_REFUSE.shape };
  }

  const target: StudioDraftTarget = block
    ? {
        place: "page_block",
        page_id: pageId!,
        block_id: block.id,
        block_type: block.type,
      }
    : { place: "page" };
  return draftCore(
    db,
    by,
    {
      requestId,
      materialIds,
      testimonialIds,
      draft: async (read, call) => {
        const source = sourceId ? await readSource(db, read.owner, sourceId) : null;
        if (source && "error" in source) return { ...source, notAsked: true as const };
        const live = await livePageAddresses(db);
        const placed = read.quotes.flatMap((t) => {
          const use = testimonialUse(t);
          return use.ok
            ? [
                {
                  content: [{ type: "text" as const, text: use.words }],
                  attribution: quoteFieldsOf({
                    id: t.id,
                    words: use.words,
                    by: use.attribution,
                  }).attribution,
                  testimonialId: t.id,
                },
              ]
            : [];
        });
        const base = {
          company: read.company,
          today: new Date(),
          brief,
          voice: read.voice,
          material: read.material,
          source: source
            ? {
                ...source,
                links: [...source.links, ...(source.address ? [source.address] : [])],
              }
            : null,
          notAgreed: read.notAgreed,
        };
        const readList: DraftRead[] = [];
        const saved = (fields: {
          name: string;
          page: NonNullable<DraftRow["page"]>;
          explanation: string;
          notes: string[];
          usage: DraftRow["usage"];
          testimonialIds: string[];
          sent: ReturnType<typeof buildDraftPayload>;
        }) => ({
          kind: "page" as const,
          name: name || fields.name,
          how: "ai" as const,
          brief,
          startFrom: null,
          document: null,
          post: null,
          page: fields.page,
          target,
          sources: source ? [{ id: source.id, title: source.title, at: source.at }] : [],
          subjects: [],
          explanation: fields.explanation,
          notes: fields.notes,
          read: [
            ...readList,
            ...fields.sent.sources.material.map((m) => ({
              material_id: m.material.id,
              kind: m.material.kind,
              title: m.material.title,
              at: m.material.at,
              url: m.material.url,
            })),
          ],
          leftOut: [...read.leftOut, ...fields.sent.leftOut],
          voiceVersion: read.voice?.version ?? null,
          usage: fields.usage,
          materialIds,
          requestId,
          testimonialIds: fields.testimonialIds,
        });
        if (block) {
          const payload = buildDraftPayload({
            ...base,
            shape: "block",
            page: {
              block: {
                type: block.type,
                current: blockWords(block),
                ...(block.type === "columns" ? { columns: block.columns.length } : {}),
              },
              words: pageWords,
              links: [...pageLinks, ...live],
            },
          });
          const drafted = await draftBlockWith(payload as typeof payload & { shape: "block" }, read.owner, block, { ...opts, ...call });
          if ("error" in drafted) return drafted;
          return saved({
            name: drafted.name || `The ${block.type}`,
            page: {
              document: {
                version: 1,
                blocks: [drafted.block],
                settings: pageSettings(),
              },
              picture_ideas: [],
              form_id: null,
            },
            explanation: drafted.explanation,
            notes: drafted.notes,
            usage: drafted.usage,
            testimonialIds: [],
            sent: payload,
          });
        }
        const payload = buildDraftPayload({
          ...base,
          shape: "page",
          page: { form: Boolean(formId), shapeLike: shape, links: live },
          quotes: placed.map((q) => ({ attribution: q.attribution })),
        });
        const drafted = await draftPageWith(payload as typeof payload & { shape: "page" }, read.owner, { formId, quotes: placed }, { ...opts, ...call });
        if ("error" in drafted) return drafted;
        return saved({
          name: drafted.name,
          page: {
            document: drafted.document,
            picture_ideas: drafted.pictureIdeas,
            form_id: formId,
          },
          explanation: drafted.explanation,
          notes: drafted.notes,
          usage: drafted.usage,
          testimonialIds: drafted.testimonialIds,
          sent: payload,
        });
      },
    },
    opts,
  );
}

/** By block. Nothing private in them: they are words for a picture on the page. */
export async function pictureIdeasFor(db: Db, pageId: string): Promise<Record<string, { description: string; shape: PictureShape }>> {
  const rows = await db
    .select({ page: studioDrafts.page })
    .from(studioDrafts)
    .where(and(eq(studioDrafts.kind, "page"), eq(studioDrafts.state, "used"), sql`${studioDrafts.usedAs}->>'kind' = 'page'`, sql`${studioDrafts.usedAs}->>'id' = ${pageId}`))
    .limit(5);
  return Object.fromEntries(rows.flatMap((r) => (r.page?.picture_ideas ?? []).map((i) => [i.block_id, { description: i.description, shape: i.shape as PictureShape }])));
}
