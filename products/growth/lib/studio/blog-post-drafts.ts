import { and, eq } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import type { User } from "@/lib/auth/session";
import { quoteFieldsOf } from "@/lib/blog/document";
import type { Db } from "@/lib/db/client";
import { studioDrafts } from "@/lib/db/schema";
import { testimonialUse } from "@/lib/feedback/testimonials";
import { markIdeaUsed } from "@/lib/listening/ideas";
import { mentionIdOf } from "@/lib/listening/material";
import { draftCore, type CoreOptions } from "./core";
import { draftBlogPostWith, type UnknownOutcome } from "./drafter";
import { REQUEST_ID, type DraftRow } from "./drafts";
import { buildDraftPayload } from "./prompt";
import { materialOn } from "./settings";
import { livePageAddresses, parseSourceId, readSource } from "./sources";
import { BLOG_POST_DRAFT_REFUSE, DRAFT_LIMITS, DRAFT_REFUSE, MATERIAL_OFF, SOURCE_REFUSE, WORDS_REFUSE } from "./words";

/** Kept for its person, never published. The customers' agreed words are placed by code. */
export interface CreateBlogPostDraftInput {
  brief?: unknown;
  materialIds?: unknown;
  sourceId?: unknown;
  testimonialIds?: unknown;
  againOf?: unknown;
  name?: unknown;
  requestId?: unknown;
}

const BRIEF_MAX = 2000;
const idList = (raw: unknown): string[] | null => (raw === undefined || raw === null ? [] : Array.isArray(raw) && raw.every((x) => typeof x === "string") ? [...new Set(raw as string[])] : null);
const str = (raw: unknown) => (typeof raw === "string" ? raw.trim() : "");

export async function createBlogPostDraft(db: Db, by: User, input: CreateBlogPostDraftInput, opts: CoreOptions): Promise<Refused | UnknownOutcome | DraftRow> {
  const made = await draftBlogPost(db, by, input, opts);
  if (!("error" in made)) await markIdeaUsed(db, made.read.flatMap((r) => mentionIdOf(r.material_id) ?? []));
  return made;
}

async function draftBlogPost(db: Db, by: User, input: CreateBlogPostDraftInput, opts: CoreOptions): Promise<Refused | UnknownOutcome | DraftRow> {
  const owner = opts.routine?.owner ?? by;
  if (input.requestId !== undefined && input.requestId !== null && (typeof input.requestId !== "string" || !REQUEST_ID.test(input.requestId))) return { error: DRAFT_REFUSE.requestId };
  const requestId = typeof input.requestId === "string" ? input.requestId : null;
  let brief = str(input.brief);
  let materialIds = idList(input.materialIds);
  let sourceId = str(input.sourceId) || null;
  let testimonialIds = idList(input.testimonialIds);
  let name = typeof input.name === "string" ? input.name.replace(/\s+/g, " ").trim() : "";
  if (input.againOf !== undefined) {
    const [again] =
      typeof input.againOf === "string" ? await db.select().from(studioDrafts).where(and(eq(studioDrafts.id, input.againOf), eq(studioDrafts.madeFor, owner.id))).limit(1) : [];
    if (!again || again.kind !== "blog_post") return { error: DRAFT_REFUSE.notFound };
    brief = brief || again.brief;
    // Material off on this server: drafting again reads nothing the first read from another product. A mention is
    // Growth's own.
    materialIds = materialIds?.length ? materialIds : materialOn() ? again.materialIds : again.materialIds.filter((id) => mentionIdOf(id));
    sourceId = sourceId ?? again.sources[0]?.id ?? null;
    testimonialIds = testimonialIds?.length ? testimonialIds : again.testimonialIds;
    name = name || again.name;
  }
  if (!materialIds) return { error: DRAFT_REFUSE.notMaterial };
  // A mention (`growth:mention/…`) is Growth's own data, so it passes whatever the switch says.
  if (materialIds.some((id) => !mentionIdOf(id)) && !materialOn()) return { error: MATERIAL_OFF };
  if (materialIds.length > DRAFT_LIMITS.material) return { error: DRAFT_REFUSE.material };
  if (!testimonialIds) return { error: WORDS_REFUSE.quoteGone };
  if (testimonialIds.length > 3) return { error: WORDS_REFUSE.tooMany };
  if (Array.isArray(input.sourceId)) return { error: SOURCE_REFUSE.one };
  if (sourceId && !parseSourceId(sourceId)) return { error: SOURCE_REFUSE.notSource };
  if (name.length > DRAFT_LIMITS.name) return { error: DRAFT_REFUSE.name };
  if (!brief) return { error: BLOG_POST_DRAFT_REFUSE.brief };
  if (brief.length > BRIEF_MAX) return { error: BLOG_POST_DRAFT_REFUSE.briefLong };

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
          return use.ok ? [{ content: [{ type: "text" as const, text: use.words }], attribution: quoteFieldsOf({ id: t.id, words: use.words, by: use.attribution }).attribution, testimonialId: t.id }] : [];
        });
        const payload = buildDraftPayload({
          shape: "blog_post",
          company: read.company,
          today: new Date(),
          brief,
          voice: read.voice,
          material: read.material,
          source: source ? { ...source, links: [...source.links, ...(source.address ? [source.address] : [])] } : null,
          notAgreed: read.notAgreed,
          quotes: placed.map((q) => ({ attribution: q.attribution })),
          page: { links: live },
        });
        const drafted = await draftBlogPostWith(payload as typeof payload & { shape: "blog_post" }, read.owner, { quotes: placed }, { ...opts, ...call });
        if ("error" in drafted) return drafted;
        return {
          kind: "blog_post" as const,
          name: name || drafted.name,
          how: "ai" as const,
          brief,
          startFrom: null,
          document: null,
          post: null,
          page: null,
          blogPost: { document: drafted.document, picture_ideas: drafted.pictureIdeas },
          target: { place: "blog_post" as const },
          sources: source ? [{ id: source.id, title: source.title, at: source.at }] : [],
          subjects: [],
          explanation: drafted.explanation,
          notes: drafted.notes,
          read: payload.sources.material.map((m) => ({ material_id: m.material.id, kind: m.material.kind, title: m.material.title, at: m.material.at, url: m.material.url })),
          leftOut: [...read.leftOut, ...payload.leftOut],
          voiceVersion: read.voice?.version ?? null,
          usage: drafted.usage,
          materialIds,
          requestId,
          testimonialIds: drafted.testimonialIds,
        };
      },
    },
    opts,
  );
}
