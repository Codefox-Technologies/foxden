import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import type { User } from "@/lib/auth/session";
import type { DbOrTx } from "@/lib/db/client";
import { campaigns, images, mentions, posts, replies, socialAccounts } from "@/lib/db/schema";
import { onlyCampaigns } from "@/lib/campaigns/only";
import { imagePath } from "@/lib/design/images";
import { waitingForPeople } from "@/lib/outward/registry";
import type { CalendarItem, CalendarKind } from "@/lib/outward/types";
import { leadFigure } from "./figure-words";
import type { NetworkId, Rendition } from "./networks/types";
import { checkPost, getPosts, type PostView } from "./posts";
import { listSeries, seriesWeeks, type SeriesWeeks } from "./series";
import { POST_STATE_COPY } from "./words";
import { blogPostFaces } from "@/lib/blog/calendar";
import { waitingWords } from "@/lib/outward/words";

/** It changes nothing, and `list_calendar`'s items keep their shape. */

export interface FacePreview {
  accountId: string;
  network: NetworkId;
  networkLabel: string;
  handle: string;
  displayName: string;
  practice: boolean;
  whose: "company" | "mine" | "someone";
  rendition: Rendition;
  /** The rendition is what was sent. */
  went: boolean;
}

export interface FaceFigure {
  accountId: string;
  network: NetworkId;
  handle: string;
  /** Null while none is read. */
  words: string | null;
  failed: boolean;
}

export interface FacePost {
  byAssistant: boolean;
  whose: string;
  previews: FacePreview[];
  pictures: Record<string, string | null>;
  figures: FaceFigure[];
  problems: string[];
}

export interface CalendarFace {
  picture: string | null;
  line: string | null;
  subject: string | null;
  post: FacePost | null;
  series: { id: string; name: string; week: number | null } | null;
  marks?: string[];
}

export function postMarks(p: Pick<PostView, "inQueue" | "state" | "repeat"> & Partial<Pick<PostView, "madeFrom">>): string[] {
  return [
    ...(p.inQueue && (p.state === "scheduled" || p.state === "waiting") ? ["In the queue"] : []),
    ...(p.repeat ? [`Repeat ${p.repeat.index} of ${p.repeat.times}`] : []),
    ...(p.madeFrom?.kind === "blog_post" ? ["From the blog"] : []),
  ];
}

export const faceKey = (i: Pick<CalendarItem, "kind" | "id">) => `${i.kind}:${i.id}`;

export async function calendarFaces(dbx: DbOrTx, viewer: User, items: readonly CalendarItem[]): Promise<Record<string, CalendarFace>> {
  const postIds = items.filter((i) => i.kind === "post").map((i) => i.id);
  const campaignIds = items.filter((i) => i.kind === "campaign").map((i) => i.id);
  const [views, subjects] = await Promise.all([
    getPosts(dbx, viewer, postIds),
    campaignIds.length ? dbx.select({ id: campaigns.id, subject: campaigns.subject }).from(campaigns).where(inArray(campaigns.id, campaignIds)) : Promise.resolve([]),
  ]);
  const weeks = new Map((await seriesWeeks(dbx, views.map((p) => p.series?.id).filter((x): x is string => !!x))).map((w) => [w.id, w]));
  const out: Record<string, CalendarFace> = {};
  for (const p of views) {
    // Its video's cover is as each rendition froze it.
    const pictures = { ...Object.fromEntries(p.media.map((m) => [m.imageId, m.name ? imagePath(m.name) : null])), ...p.covers };
    const frozen = (p.frozen ?? null) as Record<string, Rendition> | null;
    const current = frozen ? null : checkPost(p).targets;
    const previews: FacePreview[] = p.accounts
      .map((a) => {
        const rendition = frozen ? frozen[a.id] : current!.find((c) => c.account.id === a.id)?.rendered.rendition;
        if (!rendition) return null;
        return { accountId: a.id, network: a.network, networkLabel: a.networkLabel, handle: a.handle, displayName: a.displayName, practice: a.practice, whose: a.whose, rendition, went: p.targets.some((t) => t.accountId === a.id && t.state === "published") };
      })
      .filter((x): x is FacePreview => !!x);
    const first = p.media[0];
    out[`post:${p.id}`] = {
      picture: first?.name ? imagePath(first.name) : null,
      line: p.text.split("\n")[0]!.trim() || null,
      subject: null,
      series: p.series ? { id: p.series.id, name: p.series.name, week: weeks.get(p.series.id)?.weekOf[p.id] ?? null } : null,
      marks: postMarks(p),
      post: {
        byAssistant: p.preparedByAgent,
        whose: p.whose === "company" ? "Posted as the company" : `Posted as ${p.whose === "mine" ? "you" : (p.ownerName ?? "a person")}`,
        previews,
        pictures,
        figures: p.targets
          .filter((t) => t.state === "published" || t.state === "failed")
          .map((t) => ({ accountId: t.accountId, network: t.network, handle: p.accounts.find((a) => a.id === t.accountId)?.handle ?? "", words: t.state === "published" ? leadFigure(t) : null, failed: t.state === "failed" })),
        problems: p.state === "published" || p.state === "partly_published" ? [] : p.accounts.filter((a) => !a.canPost).map((a) => `${a.networkLabel}, ${a.handle}: ${a.sentence ?? a.words}`),
      },
    };
  }
  for (const c of subjects) out[`campaign:${c.id}`] = { picture: null, line: null, subject: c.subject || null, post: null, series: null, marks: [] };
  Object.assign(out, await blogPostFaces(dbx, items.filter((i) => i.kind === "blog_post").map((i) => i.id)));
  return out;
}

export interface UndatedItem {
  key: string;
  kind: CalendarKind;
  title: string;
  words: string;
  waiting: boolean;
  href: string;
  picture: string | null;
  network?: NetworkId;
}

const UNDATED_EACH = 12;

/** Nothing with a day of its own. */
export async function calendarUndated(dbx: DbOrTx, viewer: User): Promise<UndatedItem[]> {
  const [drafts, emails, waiting] = await Promise.all([
    dbx.select({ id: posts.id, name: posts.name, media: posts.media }).from(posts).where(and(eq(posts.state, "draft"), isNull(posts.publishAt))).orderBy(desc(posts.updatedAt)).limit(UNDATED_EACH),
    dbx.select({ id: campaigns.id, name: campaigns.name }).from(campaigns).where(and(eq(campaigns.state, "draft"), onlyCampaigns())).orderBy(desc(campaigns.updatedAt)).limit(UNDATED_EACH),
    waitingForPeople(dbx, viewer),
  ]);
  const [pictures, networks] = await Promise.all([
    postPictures(dbx, drafts.map((d) => d.media[0]?.image_id).filter((x): x is string => !!x)),
    replyNetworks(dbx, waiting.filter((w) => w.kind === "reply").map((w) => w.id)),
  ]);
  return [
    ...waiting
      .filter((w) => w.kind !== "post" && w.kind !== "campaign")
      // A blog post a tool asked to publish is on its day; only a change to the blog's settings has none.
      .filter((w) => w.kind !== "blog_post" || w.id === "settings")
      .map((w) => ({ key: `${w.kind}:${w.id}`, kind: w.kind, title: w.title, words: waitingWords(w.decide), waiting: true, href: w.href, picture: null, ...(networks.has(w.id) ? { network: networks.get(w.id)! } : {}) })),
    ...drafts.map((d) => ({ key: `post:${d.id}`, kind: "post" as const, title: d.name, words: POST_STATE_COPY.draft.label, waiting: false, href: `/posts/${d.id}`, picture: d.media[0] ? (pictures.get(d.media[0].image_id) ?? null) : null })),
    ...emails.map((c) => ({ key: `campaign:${c.id}`, kind: "campaign" as const, title: c.name, words: "Draft", waiting: false, href: `/campaigns/${c.id}`, picture: null })),
  ];
}

async function replyNetworks(dbx: DbOrTx, ids: string[]): Promise<Map<string, NetworkId>> {
  if (!ids.length) return new Map();
  const rows = await dbx
    .select({ id: replies.id, account: socialAccounts.network, mention: mentions.network })
    .from(replies)
    .leftJoin(socialAccounts, eq(socialAccounts.id, replies.accountId))
    .leftJoin(mentions, eq(mentions.id, replies.mentionId))
    .where(inArray(replies.id, ids));
  return new Map(rows.flatMap((r) => { const n = r.account ?? r.mention; return n ? [[r.id, n as NetworkId] as const] : []; }));
}

async function postPictures(dbx: DbOrTx, ids: string[]): Promise<Map<string, string>> {
  if (!ids.length) return new Map();
  const rows = await dbx.select({ id: images.id, name: images.name }).from(images).where(inArray(images.id, ids));
  return new Map(rows.map((r) => [r.id, imagePath(r.name)]));
}


export async function calendarSeries(dbx: DbOrTx): Promise<SeriesWeeks[]> {
  const all = await listSeries(dbx);
  return seriesWeeks(dbx, all.filter((x) => x.weekday !== null).map((x) => x.id));
}
