import { testSentence } from "@/lib/campaigns/subject-test";
import { archiveLine } from "@/lib/emails/archive-words";
import { and, eq, gte, inArray, lt, or, sql } from "drizzle-orm";
import { isRefused } from "@/lib/access/manage";
import { count } from "@/lib/audience/words";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import type { DbOrTx } from "@/lib/db/client";
import { campaigns, segments, topics, users } from "@/lib/db/schema";
import { capHeldAt, getCampaign } from "@/lib/campaigns/campaigns";
import { campaignFingerprint } from "@/lib/campaigns/fingerprint";
import { onlyCampaigns } from "@/lib/campaigns/only";
import { releaseCampaign } from "@/lib/campaigns/release";
import { listWaiting } from "@/lib/campaigns/waiting";
import { audienceWords, CAMPAIGN_REFUSE, CAMPAIGN_STATE_COPY, sendHourLine } from "@/lib/campaigns/words";
import type { CalendarItem, OutwardSource } from "../types";
import { waitingWords } from "../words";

/**
 * The campaigns that wait, each released by a person who can manage Growth, and the campaigns on the calendar once
 * they have a time. Only a scheduled campaign moves, by the one rule that schedules it (`releaseCampaign`).
 */

const ONLY_SCHEDULED = "Only a scheduled email moves on the calendar. Open it to send or schedule it.";

type Row = typeof campaigns.$inferSelect & { topicName: string | null; segmentName: string | null };

const toneOf = (tone: string): CalendarItem["tone"] => (tone === "success" || tone === "warning" || tone === "danger" || tone === "info" ? tone : null);

const movableBy = (viewer: User, c: Pick<Row, "state" | "scheduledAt">, now: Date) =>
  c.state === "scheduled" && !!c.scheduledAt && c.scheduledAt.getTime() > now.getTime() && viewer.kind !== "agent" && canManage(viewer);

async function itemOf(dbx: DbOrTx, c: Row, viewer: User, now: Date): Promise<CalendarItem> {
  const at = c.state === "scheduled" ? c.scheduledAt : c.state === "waiting" ? (c.askedFor ?? c.askedAt) : c.startedAt;
  const copy = CAMPAIGN_STATE_COPY[c.state];
  const decide = viewer.kind !== "agent" && canManage(viewer);
  const words = c.state === "waiting" ? waitingWords(decide) : c.state === "scheduled" && c.fennecWaitSince ? "Waiting for Fennec" : copy.label;
  const movable = movableBy(viewer, c, now);
  const topicName = c.frozen?.topic.name ?? c.topicName;
  const segmentName = c.frozen ? (c.frozen.audience.kind === "segment" ? c.frozen.audience.name : null) : c.segmentName;
  return {
    kind: "campaign",
    id: c.id,
    title: c.name,
    at: at ?? c.updatedAt,
    state: c.state,
    words,
    tone: c.state === "waiting" ? "warning" : toneOf(copy.tone),
    href: `/campaigns/${c.id}`,
    movable,
    ...(movable ? { fingerprint: await campaignFingerprint(dbx, c) } : {}),
    where: audienceWords({ audience: c.audience, topicName, segmentName }),
  };
}

const select = (dbx: DbOrTx) =>
  dbx
    .select({ c: campaigns, topicName: topics.name, segmentName: segments.name })
    .from(campaigns)
    .leftJoin(topics, eq(topics.id, campaigns.topicId))
    .leftJoin(segments, eq(segments.id, campaigns.segmentId));

export const campaignSource: OutwardSource = {
  kind: "campaign",
  async waiting(dbx: DbOrTx, viewer) {
    const rows = await listWaiting(dbx);
    const askers = rows.map((r) => r.campaign.askedBy).filter((id): id is string => id !== null);
    const kinds = new Map(askers.length ? (await dbx.select({ id: users.id, kind: users.kind }).from(users).where(inArray(users.id, askers))).map((u) => [u.id, u.kind]) : []);
    const decide = viewer.kind !== "agent" && canManage(viewer);
    const archived = await Promise.all(rows.map(({ campaign: c }) => archiveLine(dbx, c)));
    const now = new Date();
    const held = await Promise.all(rows.map(({ campaign: c, split }) => ("error" in split ? 0 : capHeldAt(dbx, c, split.receive, c.askedFor && c.askedFor > now ? c.askedFor : now))));
    return rows.map(({ campaign: c, split }, i) => ({
      kind: "campaign" as const,
      id: c.id,
      title: c.name,
      detail: c.subject || "No subject yet",
      href: `/campaigns/${c.id}`,
      asks: c.askedFor ? "Send it" : "Send it now",
      askedBy: c.askedBy ? { id: c.askedBy, name: c.askedByName ?? "An agent", agent: kinds.get(c.askedBy) === "agent" } : null,
      askedAt: c.askedAt ?? c.updatedAt,
      askedFor: c.askedFor,
      note: c.askNote,
      // Said on the ask card, because they are part of the release: a test's winner goes to the rest, one let past the
      // frequency cap goes even to people at it, and one may be sent across the hours its people open.
      where:
        "error" in split
          ? split.error
          : `${count(split.receive - held[i]!, "person", "people")} will receive it: ${audienceWords(c)}${held[i] ? `. ${count(held[i]!, "more is", "more are")} at the frequency cap` : ""}${c.pastCap ? ". Goes even to people at the frequency cap" : ""}${c.subjectTest ? `. ${testSentence(c.subjectTest, split.receive)}` : ""}${archived[i] ? `${c.subjectTest ? "" : "."} ${archived[i]}` : ""}${c.sendTiming === "person_hour" ? `${c.subjectTest || archived[i] ? "" : "."} ${sendHourLine(c.sendWindowHours)}` : ""}`,
      decide,
    }));
  },

  // With no audience read.
  async counts(dbx: DbOrTx, viewer) {
    const [row] = await dbx.select({ n: sql<number>`count(*)::int` }).from(campaigns).where(and(eq(campaigns.state, "waiting"), onlyCampaigns()));
    const n = Math.min(row?.n ?? 0, 50);
    return { waiting: n, decide: viewer.kind !== "agent" && canManage(viewer) ? n : 0 };
  },

  async between(dbx, from, to, viewer) {
    const inRange = (col: typeof campaigns.scheduledAt | typeof campaigns.startedAt) => and(gte(col, from), lt(col, to));
    const rows = await select(dbx).where(
      and(
        onlyCampaigns(),
        or(
          and(eq(campaigns.state, "scheduled"), inRange(campaigns.scheduledAt)),
          and(eq(campaigns.state, "waiting"), sql`coalesce(${campaigns.askedFor}, ${campaigns.askedAt}) >= ${from.toISOString()}::timestamptz AND coalesce(${campaigns.askedFor}, ${campaigns.askedAt}) < ${to.toISOString()}::timestamptz`),
          and(inArray(campaigns.state, ["sending", "paused", "sent", "cancelled"]), inRange(campaigns.startedAt)),
        ),
      ),
    );
    const now = new Date();
    return Promise.all(rows.map((r) => itemOf(dbx, { ...r.c, topicName: r.topicName, segmentName: r.segmentName }, viewer, now)));
  },

  async move(db, by, id, to, via) {
    const c = await getCampaign(db, id);
    if (!c) return { error: CAMPAIGN_REFUSE.notFound };
    if (c.state !== "scheduled") return { error: ONLY_SCHEDULED };
    const done = await releaseCampaign(db, by, id, { at: to.at, fingerprint: to.fingerprint, via });
    if (isRefused(done)) return done;
    const [row] = await select(db).where(eq(campaigns.id, id)).limit(1);
    return { item: await itemOf(db, { ...row!.c, topicName: row!.topicName, segmentName: row!.segmentName }, by, new Date()), said: null };
  },
};
