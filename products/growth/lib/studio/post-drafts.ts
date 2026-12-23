import { and, eq, inArray } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import type { User } from "@/lib/auth/session";
import type { Db } from "@/lib/db/client";
import { socialAccounts, studioDrafts, type DraftRead, type StudioDraftTarget } from "@/lib/db/schema";
import type { SocialNetworkId } from "@/lib/db/schema/social";
import { NETWORKS } from "@/lib/social/networks";
import { limitsFor, type AccountForRender } from "@/lib/social/render";
import { getPost } from "@/lib/social/posts";
import { isZone } from "@/lib/time/zones";
import { draftCore, type CoreOptions } from "./core";
import { placeInPost } from "./customer-words";
import { draftPostWith, type UnknownOutcome } from "./drafter";
import { REQUEST_ID, type DraftRow } from "./drafts";
import { plannedInstant, seriesGapDays, seriesRow } from "./gaps";
import { buildDraftPayload } from "./prompt";
import { materialOn } from "./settings";
import { livePageAddresses, parseSourceId, readSource, seriesPosts } from "./sources";
import { DRAFT_LIMITS, DRAFT_REFUSE, MATERIAL_OFF, POST_DRAFT_REFUSE, SOURCE_REFUSE, WORDS_REFUSE } from "./words";
import { quoteBlockFor } from "@/lib/feedback/testimonials";
import { mentionIdOf } from "@/lib/listening/material";

/** Never placed, scheduled or posted. Each account is connected and of one voice (an assistant's only the company's). */
export interface CreatePostDraftInput {
  brief?: unknown;
  materialIds?: unknown;
  sourceId?: unknown;
  testimonialId?: unknown;
  accountIds?: unknown;
  postId?: unknown;
  seriesId?: unknown;
  day?: unknown;
  againOf?: unknown;
  name?: unknown;
  requestId?: unknown;
  /** The person's own words, read as their request. */
  currentWords?: unknown;
  timeZone?: unknown;
}

const idList = (raw: unknown): string[] | null => (raw === undefined || raw === null ? [] : Array.isArray(raw) && raw.every((x) => typeof x === "string") ? [...new Set(raw as string[])] : null);
const str = (raw: unknown) => (typeof raw === "string" ? raw.trim() : "");

/** Each connected and of the asker's one voice. */
async function readAccounts(db: Db, owner: User, ids: readonly string[]): Promise<Refused | Array<AccountForRender & { id: string; ownerId: string | null }>> {
  if (!ids.length) return { error: POST_DRAFT_REFUSE.accounts };
  const rows = await db.select().from(socialAccounts).where(inArray(socialAccounts.id, [...ids]));
  if (rows.length !== ids.length || rows.some((r) => r.state === "disconnected")) return { error: POST_DRAFT_REFUSE.accountGone };
  const owners = new Set(rows.map((r) => r.ownerId));
  if (owners.size > 1) return { error: POST_DRAFT_REFUSE.voices };
  const ownerId = rows[0]!.ownerId;
  if (ownerId !== null && owner.kind === "agent") return { error: POST_DRAFT_REFUSE.agentOwn };
  if (ownerId !== null && ownerId !== owner.id) return { error: POST_DRAFT_REFUSE.voices };
  // The draft's accounts, and the post made from it, keep the order the person chose them in.
  const byId = new Map(rows.map((r) => [r.id, r]));
  return ids.map((id) => byId.get(id)!).map((r) => ({ id: r.id, ownerId: r.ownerId, network: r.network as SocialNetworkId, handle: r.handle, limits: (r.limits ?? {}) as Record<string, unknown> }));
}

export async function createPostDraft(db: Db, by: User, input: CreatePostDraftInput, opts: CoreOptions): Promise<Refused | UnknownOutcome | DraftRow> {
  const owner = opts.routine?.owner ?? by;
  if (input.requestId !== undefined && input.requestId !== null && (typeof input.requestId !== "string" || !REQUEST_ID.test(input.requestId))) return { error: DRAFT_REFUSE.requestId };
  const requestId = typeof input.requestId === "string" ? input.requestId : null;
  let brief = str(input.brief);
  let materialIds = idList(input.materialIds);
  let sourceId = str(input.sourceId) || null;
  let testimonialIds = idList(input.testimonialId === undefined || input.testimonialId === null || input.testimonialId === "" ? [] : [input.testimonialId]);
  let accountIds = idList(input.accountIds);
  let postId = str(input.postId) || null;
  let seriesId = str(input.seriesId) || null;
  let day = str(input.day) || null;
  let name = typeof input.name === "string" ? input.name.replace(/\s+/g, " ").trim() : "";
  const zone = isZone(input.timeZone) ? input.timeZone : "UTC";
  if (input.againOf !== undefined) {
    const [again] = typeof input.againOf === "string" ? await db.select().from(studioDrafts).where(and(eq(studioDrafts.id, input.againOf), eq(studioDrafts.madeFor, owner.id))).limit(1) : [];
    if (!again || again.kind !== "post" || !again.post) return { error: DRAFT_REFUSE.notFound };
    brief = brief || again.brief;
    materialIds = materialIds?.length ? materialIds : materialOn() ? again.materialIds : [];
    sourceId = sourceId ?? again.sources[0]?.id ?? null;
    testimonialIds = testimonialIds?.length ? testimonialIds : again.testimonialIds;
    accountIds = accountIds?.length ? accountIds : again.post.accounts;
    if (again.target.place === "post") postId = postId ?? again.target.post_id ?? null;
    if (again.target.place === "series_gap") {
      seriesId = seriesId ?? again.target.series_id;
      day = day ?? again.target.day;
    }
    name = name || again.name;
  }
  if (!materialIds) return { error: DRAFT_REFUSE.notMaterial };
  // A mention is someone else's words, which a post would carry beyond listening's keeping and its copies' reach
  // (`stripCopies` reaches email documents, not a post): a post draft takes none.
  if (materialIds.some((id) => mentionIdOf(id))) return { error: POST_DRAFT_REFUSE.mention };
  if (materialIds.length && !materialOn()) return { error: MATERIAL_OFF };
  if (materialIds.length > DRAFT_LIMITS.material) return { error: DRAFT_REFUSE.material };
  if (!testimonialIds) return { error: WORDS_REFUSE.quoteGone };
  if (testimonialIds.length > 1) return { error: POST_DRAFT_REFUSE.oneQuote };
  if (!accountIds) return { error: POST_DRAFT_REFUSE.accounts };
  if (Array.isArray(input.sourceId)) return { error: SOURCE_REFUSE.one };
  if (sourceId && !parseSourceId(sourceId)) return { error: SOURCE_REFUSE.notSource };
  if (name.length > DRAFT_LIMITS.name) return { error: DRAFT_REFUSE.name };
  if (brief.length > 1000) return { error: DRAFT_REFUSE.brief };
  if (day && !seriesId) return { error: POST_DRAFT_REFUSE.day };
  if (day && !/^\d{4}-\d{2}-\d{2}$/.test(day)) return { error: POST_DRAFT_REFUSE.day };

  let currentWords = typeof input.currentWords === "string" ? input.currentWords.slice(0, 4000) : "";
  let target: StudioDraftTarget = { place: "post" };
  let series: { name: string; about: string; posts: string[]; week: number } | null = null;
  if (postId) {
    const post = await getPost(db, owner, postId);
    if (!post) return { error: POST_DRAFT_REFUSE.notPost };
    if (!accountIds.length) accountIds = post.accounts.map((a) => a.id);
    currentWords = currentWords || post.text;
    target = { place: "post", post_id: post.id };
  }
  if (seriesId) {
    const s = await seriesRow(db, seriesId);
    if (!s) return { error: POST_DRAFT_REFUSE.noSeries };
    const past = await seriesPosts(db, s.id, 3);
    if (!accountIds.length) accountIds = past[0]?.accountIds ?? [];
    let week = past.length + 1;
    if (day) {
      if (!s.weekday) return { error: POST_DRAFT_REFUSE.noDay(s.name) };
      const gap = (await seriesGapDays(db, s.id, zone)).find((g) => g.day === day);
      if (!gap) return { error: POST_DRAFT_REFUSE.notGap(s.name) };
      week = gap.week;
    }
    series = { name: s.name, about: s.about, posts: past.map((p) => p.text).filter(Boolean), week };
    if (day) target = { place: "series_gap", series_id: s.id, day, at: "", zone };
  }
  const accounts = await readAccounts(db, owner, accountIds);
  if ("error" in accounts) return accounts;
  if (target.place === "series_gap") target = { ...target, at: (await plannedInstant(db, target.series_id, target.day, zone, { ownerId: accounts[0]!.ownerId })).toISOString() };
  // A series' empty week may draft from its line and its past posts alone; anything else needs something to write from.
  if (!brief && !sourceId && !materialIds.length && !currentWords.trim() && target.place !== "series_gap") return { error: POST_DRAFT_REFUSE.empty };

  const networks = [...new Set(accounts.map((a) => a.network))].map((network) => ({
    network,
    limit: Math.min(...accounts.filter((a) => a.network === network).map((a) => limitsFor(NETWORKS[network], a).text.max)),
  }));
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
        const quote = read.quotes[0] ?? null;
        const payload = buildDraftPayload({
          shape: "post",
          company: read.company,
          today: new Date(),
          brief,
          voice: read.voice,
          material: read.material,
          networks,
          currentWords,
          series,
          source: source ? { ...source, links: [...source.links, ...(source.address ? [source.address] : [])] } : null,
          // As they agreed to be named: never a name they chose not to show.
          quotes: quote ? [{ attribution: quoteBlockFor(quote)?.attribution || "a customer" }] : [],
          notAgreed: read.notAgreed,
          page: { links: live },
        });
        const drafted = await draftPostWith(payload as typeof payload & { shape: "post" }, read.owner, accounts, { ...opts, ...call });
        if ("error" in drafted) return drafted;
        let { text, versions } = drafted;
        const link = drafted.link ?? source?.address ?? null;
        const notes = [...drafted.notes];
        if (quote) {
          const q = quoteBlockFor(quote);
          if (q) {
            const placed = placeInPost({ text, versions, link }, { words: q.content.map((n) => n.text).join(""), attribution: q.attribution }, accounts);
            text = placed.text;
            versions = placed.versions;
            notes.push(...placed.notes);
          }
        }
        const readList: DraftRead[] = payload.sources.material.map((m) => ({ material_id: m.material.id, kind: m.material.kind, title: m.material.title, at: m.material.at, url: m.material.url }));
        return {
          kind: "post" as const,
          name: name || drafted.name,
          how: "ai" as const,
          brief,
          startFrom: null,
          document: null,
          post: { text, versions, link, accounts: accounts.map((a) => a.id), networks: networks.map((n) => n.network), picture_idea: drafted.pictureIdea },
          target,
          sources: source ? [{ id: source.id, title: source.title, at: source.at }] : [],
          subjects: [],
          explanation: drafted.explanation,
          notes,
          read: readList,
          leftOut: [...read.leftOut, ...payload.leftOut],
          voiceVersion: read.voice?.version ?? null,
          usage: drafted.usage,
          materialIds,
          requestId,
          testimonialIds: quote ? [quote.id] : [],
        };
      },
    },
    opts,
  );
}
