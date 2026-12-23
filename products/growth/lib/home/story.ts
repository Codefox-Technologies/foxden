import { sql } from "drizzle-orm";
import type { User } from "@/lib/auth/session";
import { campaignLooks, lastSends, type SendCard } from "@/lib/home/brief";
import type { DbOrTx } from "@/lib/db/client";
import { postFiguresSince, type PostFigureRow } from "@/lib/results/social";
import { moneyList, type MoneyLike } from "@/lib/revenue/money";
import { dealPath, listWonDeals, mayReadRevenue, revenueNotYet, type DealPathTouch } from "@/lib/revenue/revenue";
import { networkOfTouch } from "@/lib/revenue/touch-words";
import type { WaitingItem } from "@/lib/outward/types";
import { NETWORKS } from "@/lib/social/networks";
import { usualOf } from "@/lib/social/usual";
import type { NetworkId } from "@/lib/social/networks/types";

/**
 * Home's story: the last seven days, told by their best true thing. Seven days back from now, never "this week": on a
 * Monday morning a calendar week has nothing in it yet. Every figure is a row someone can open. A network's figure is
 * compared only with the same network's own, and a deal is marketing's only where the credit table says so.
 */

export const STORY_DAYS = 7;
const DAY_MS = 86_400_000;
/** A send smaller than this says nothing by its share: "50% clicked" of two people. */
export const LEAST_DELIVERED = 20;
/** A network's usual is an average of at least this many other posts on it. */
const LEAST_POSTS = 3;

export const MILESTONES = [100, 250, 500, 1_000, 2_500, 5_000, 10_000, 25_000, 50_000, 100_000, 250_000, 500_000, 1_000_000] as const;

/** The largest milestone passed between two counts of the list, or null. */
export function milestonePassed(before: number, now: number): number | null {
  return [...MILESTONES].reverse().find((m) => before < m && now >= m) ?? null;
}

export interface Joined {
  /** Never an import. */
  now: number;
  before: number;
  through: { name: string; href: string; n: number } | null;
  /** The oldest first; they add up to `now`. */
  days: number[];
  faces: Array<{ id: string; name: string }>;
}

export interface PathStep {
  id: number;
  at: Date;
  words: string;
  touch: Pick<DealPathTouch, "kind" | "source" | "medium" | "campaign" | "referrerHost" | "clickKind">;
  thing: DealPathTouch["thing"];
  picture: string | null;
}

export interface WonStory {
  id: string;
  company: string;
  value: MoneyLike | null;
  wonAt: Date;
  kind: "brought" | "helped";
  person: string | null;
  steps: PathStep[];
  others: { n: number; worth: string | null };
}

export interface PostStory {
  post: PostFigureRow;
  network: NetworkId;
  label: string;
  value: number;
  /** Over the company's other posts of the last ninety days; null with too few to say. */
  usual: number | null;
}

export type StorySend = SendCard & { picture: string | null; subject: string };

export interface Grew {
  total: number;
  added: number;
  by: Array<{ source: string; n: number }>;
}

export interface HomeStory {
  joined: Joined;
  milestone: number | null;
  grew: Grew;
  won: WonStory | null;
  post: PostStory | null;
  send: StorySend | null;
  past: { post: PostStory | null; send: StorySend | null };
}

/**
 * A deal's touches as a story of four steps at most, nothing twice running. A plain return visit to the company's own
 * site is dropped: it says nothing.
 */
export function storySteps<T extends Pick<DealPathTouch, "kind" | "source" | "referrerHost" | "clickKind" | "words" | "thing">>(touches: readonly T[], max = 4): T[] {
  const says = (t: T) => t.kind !== "visit" || Boolean(t.source || t.referrerHost || t.clickKind || t.thing);
  const told = touches.filter((t, i) => i === 0 || says(t)).filter((t, i, all) => i === 0 || t.words !== all[i - 1]!.words);
  if (told.length <= max) return told;
  // The first, then the latest ones: what closed it is nearer the end than the middle.
  return [told[0]!, ...told.slice(-(max - 1))];
}

/** Null when none has a figure. */
export function bestPost(rows: readonly PostFigureRow[], since: Date): PostStory | null {
  let best: (PostStory & { ratio: number }) | null = null;
  for (const post of rows) {
    if (post.publishedAt < since) continue;
    for (const line of post.lines) {
      if (!line.value) continue;
      const others = rows.filter((r) => r.id !== post.id).flatMap((r) => r.lines.filter((l) => l.network === line.network && l.label === line.label).map((l) => l.value));
      const usual = usualOf(others, LEAST_POSTS);
      const ratio = usual ? line.value / usual : 1;
      if (!best || ratio > best.ratio) best = { post, network: line.network, label: line.label, value: line.value, usual, ratio };
    }
  }
  if (!best) return null;
  const { ratio: _ratio, ...story } = best;
  return story;
}

async function joinedLately(dbx: DbOrTx, now: Date): Promise<Joined & { addedSince: number; total: number; by: Grew["by"] }> {
  const since = new Date(now.getTime() - STORY_DAYS * DAY_MS).toISOString();
  const before = new Date(now.getTime() - 2 * STORY_DAYS * DAY_MS).toISOString();
  const [[counted], [top], faces, daily, by] = (await Promise.all([
    dbx.execute(sql`
      SELECT count(*)::int AS total, count(*) FILTER (WHERE created_at >= ${since}::timestamptz)::int AS added,
             count(*) FILTER (WHERE source IN ('form', 'guide') AND created_at >= ${since}::timestamptz)::int AS now,
             count(*) FILTER (WHERE source IN ('form', 'guide') AND created_at >= ${before}::timestamptz AND created_at < ${since}::timestamptz)::int AS before
      FROM contacts WHERE archived_at IS NULL`),
    dbx.execute(sql`
      SELECT c.source, c.source_detail AS id, coalesce(f.name, g.name) AS name, count(*)::int AS n
      FROM contacts c LEFT JOIN forms f ON c.source = 'form' AND f.id = c.source_detail LEFT JOIN guides g ON c.source = 'guide' AND g.id = c.source_detail
      WHERE c.archived_at IS NULL AND c.source IN ('form', 'guide') AND c.created_at >= ${since}::timestamptz AND coalesce(f.name, g.name) IS NOT NULL
      GROUP BY 1, 2, 3 ORDER BY n DESC, id LIMIT 1`),
    dbx.execute(sql`
      SELECT id, concat_ws(' ', first_name, last_name) AS name FROM contacts
      WHERE archived_at IS NULL AND source IN ('form', 'guide') AND created_at >= ${since}::timestamptz AND first_name IS NOT NULL AND last_name IS NOT NULL
      ORDER BY created_at DESC, id LIMIT 6`),
    dbx.execute(sql`
      SELECT least(${STORY_DAYS - 1}, floor(extract(epoch FROM (created_at - ${since}::timestamptz)) / 86400))::int AS day, count(*)::int AS n FROM contacts
      WHERE archived_at IS NULL AND source IN ('form', 'guide') AND created_at >= ${since}::timestamptz GROUP BY 1`),
    dbx.execute(sql`
      SELECT source, count(*)::int AS n FROM contacts
      WHERE archived_at IS NULL AND created_at >= ${since}::timestamptz GROUP BY 1 ORDER BY n DESC, source`),
  ])) as unknown as [Array<{ total: number; added: number; now: number; before: number }>, Array<{ source: string; id: string; name: string; n: number }>, Array<{ id: string; name: string }>, Array<{ day: number; n: number }>, Array<{ source: string; n: number }>];
  return {
    now: counted?.now ?? 0,
    before: counted?.before ?? 0,
    through: top ? { name: top.name, n: top.n, href: `/${top.source === "form" ? "forms" : "guides"}/${top.id}` } : null,
    days: Array.from({ length: STORY_DAYS }, (_, d) => daily.find((x) => x.day === d)?.n ?? 0),
    faces: [...faces],
    addedSince: counted?.added ?? 0,
    total: counted?.total ?? 0,
    by: by.map((r) => ({ source: r.source, n: r.n })),
  };
}

async function wonLately(dbx: DbOrTx, viewer: User, now: Date): Promise<WonStory | null> {
  if (!(await mayReadRevenue(dbx, viewer)) || (await revenueNotYet(dbx))) return null;
  const { deals } = await listWonDeals(dbx, { period: "this_month", span: { from: new Date(now.getTime() - STORY_DAYS * DAY_MS), to: now, name: "Last seven days" }, limit: 50 });
  const ours = deals.filter((d) => d.kind !== "none").sort((a, b) => (b.value?.minor ?? 0) - (a.value?.minor ?? 0));
  const lead = ours[0];
  const path = lead && (await dealPath(dbx, lead.id));
  if (!lead || !path || path.kind === "none") return null;
  const steps = storySteps(path.touches);
  const looks = await campaignLooks(dbx, steps.flatMap((s) => (s.thing?.kind === "campaign" ? [s.thing.id] : [])));
  const worth = new Map<string, number>();
  for (const d of ours.slice(1)) if (d.value) worth.set(d.value.currency, (worth.get(d.value.currency) ?? 0) + d.value.minor);
  return {
    id: lead.id,
    company: lead.companyName ?? lead.title,
    value: lead.value,
    wonAt: lead.wonAt,
    kind: path.kind,
    person: path.people.find((p) => p.name)?.name ?? null,
    steps: steps.map((s) => ({ id: s.id, at: s.at, words: s.words, touch: s, thing: s.thing, picture: s.thing ? (looks.get(s.thing.id)?.picture ?? null) : null })),
    others: { n: ours.length - 1, worth: worth.size ? moneyList([...worth].map(([currency, minor]) => ({ currency, minor }))) : null },
  };
}

export async function homeStory(dbx: DbOrTx, viewer: User, now: Date = new Date()): Promise<HomeStory> {
  const recent = new Date(now.getTime() - 2 * STORY_DAYS * DAY_MS);
  const [people, won, posts, sends] = await Promise.all([
    joinedLately(dbx, now),
    wonLately(dbx, viewer, now),
    postFiguresSince(dbx, new Date(now.getTime() - 90 * DAY_MS), 100),
    lastSends(dbx, 8),
  ]);
  const told = sends.filter((s) => s.tracked && s.startedAt && s.delivered >= LEAST_DELIVERED && s.clicked.n > 0).sort((a, b) => b.clicked.n - a.clicked.n);
  const looks = await campaignLooks(dbx, told.map((s) => s.campaignId));
  const pictured: StorySend[] = told.map((s) => ({ ...s, picture: looks.get(s.campaignId)?.picture ?? null, subject: looks.get(s.campaignId)?.subject || s.name }));
  const { addedSince, total, by, ...joined } = people;
  return {
    joined,
    milestone: milestonePassed(total - addedSince, total),
    grew: { total, added: addedSince, by },
    won,
    post: bestPost(posts, recent),
    send: pictured.find((s) => s.startedAt! >= recent) ?? null,
    past: { post: bestPost(posts, new Date(0)), send: pictured[0] ?? null },
  };
}

const n = (v: number) => v.toLocaleString("en-GB");

const CAME: Record<string, string> = { form: "signed up", guide: "asked for a guide", fennec: "from Customers", import: "imported", added: "added by hand" };

/** So a list grown by an import never reads "0 joined" under it. */
export function grewLine(g: Grew): string {
  const parts = g.by.filter((b) => b.n > 0).map((b) => `${n(b.n)} ${CAME[b.source] ?? "added"}`);
  const ways = parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : (parts[0] ?? "");
  return ways ? `${people(g.total)} now: ${ways} this week.` : `${people(g.total)} now.`;
}

const people = (v: number) => `${n(v)} ${v === 1 ? "person" : "people"}`;

/** In the order a company would tell it: money in, a milestone, people, a post, an email. */
export type Lead = "won" | "milestone" | "joined" | "post" | "send" | "quiet";

export function leadOf(s: HomeStory): Lead {
  if (s.won) return "won";
  if (s.milestone) return "milestone";
  if (s.joined.now > 0) return "joined";
  if (s.post?.usual && s.post.value > s.post.usual) return "post";
  if (s.send) return "send";
  return "quiet";
}

export function headlineOf(s: HomeStory, list: number, begun = true): string {
  switch (leadOf(s)) {
    case "won":
      return s.won!.kind === "brought" ? `Your marketing brought in ${s.won!.company}` : `Your marketing helped win ${s.won!.company}`;
    case "milestone":
      return `Your list just passed ${n(s.milestone!)} people`;
    case "joined":
      return `${people(s.joined.now)} joined you this past week`;
    case "post":
      return `“${s.post!.post.name}” is doing better than usual on ${NETWORKS[s.post!.network].label}`;
    case "send":
      return `${people(s.send!.clicked.n)} clicked in “${s.send!.name}”`;
    case "quiet":
      if (!begun) return "Let's get your first email out";
      return list > 0 ? `A quiet week. ${people(list)} could hear from you` : "A quiet week. Say something new";
  }
}

export function stepWords(t: Pick<DealPathTouch, "kind" | "source" | "medium" | "campaign" | "referrerHost" | "clickKind" | "thing">): { did: string; where: string } {
  if (t.kind === "email_click") return { did: "Clicked in", where: t.thing?.name ?? "your email" };
  if (t.kind === "booking") return { did: "Booked a meeting from", where: t.thing?.name ?? "your email" };
  if (t.kind === "signup") return { did: "Signed up on", where: t.thing?.name ?? "your form" };
  if (t.kind === "referral") return { did: "Came through", where: t.thing?.name ?? "a referral" };
  const ad = Boolean(t.clickKind && t.clickKind !== "fbclid") || /^(cpc|ppc|paid)/.test(t.medium);
  const network = networkOfTouch(t);
  const google = !network && /google/.test(`${t.source} ${t.referrerHost}`);
  const where = network ? NETWORKS[network].label : google ? "Google" : t.referrerHost.replace(/^www\./, "") || t.source;
  if (where) return { did: ad ? "Clicked your ad on" : google || /organic/.test(t.medium) ? "Found you on" : "Came from", where };
  return t.thing?.name ? { did: "Read", where: t.thing.name } : { did: "Came to", where: "your website" };
}

/** What has a date it would miss first, soonest first. */
export function turnOrder(items: readonly WaitingItem[], now: Date): WaitingItem[] {
  const shown: readonly string[] = ["campaign", "post", "blog_post", "page", "form", "reply"];
  const rank = (i: WaitingItem) => (i.askedFor && i.askedFor > now ? 0 : shown.includes(i.kind) ? 1 : 2);
  return items
    .filter((i) => i.decide && !i.byHand)
    .sort((a, b) => rank(a) - rank(b) || (rank(a) === 0 ? a.askedFor!.getTime() - b.askedFor!.getTime() : a.askedAt.getTime() - b.askedAt.getTime()));
}
