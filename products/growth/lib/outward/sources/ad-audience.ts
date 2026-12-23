import { and, eq, isNotNull, isNull, ne, sql } from "drizzle-orm";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import type { DbOrTx } from "@/lib/db/client";
import { adAudiences, users } from "@/lib/db/schema";
import { getAdsSettings } from "@/lib/paid/permission";
import { getAudience, storyOf, type AudienceView } from "@/lib/paid/audiences";
import { ASKS_FOR } from "@/lib/paid/words";
import type { OutwardSource, WaitingItem } from "../types";

/**
 * `<id>:held` is the people a tool changed who wait to join a live audience; `question`, new words for the ads
 * question. A manager decides each.
 */
const where = (a: AudienceView, people: number) => {
  const dests = a.destinations.filter((d) => d.state !== "removed");
  const what = a.kind === "companies" ? "company names and domains" : "hashed addresses";
  return `${people === 1 ? "1 person's" : `${people.toLocaleString("en-GB")} people's`} ${what} to ${dests.map((d) => d.name).join(", ") || "no ad account yet"}`;
};

export const adAudienceSource: OutwardSource = {
  kind: "ad_audience",
  async waiting(dbx: DbOrTx, viewer: User): Promise<WaitingItem[]> {
    const decide = viewer.kind !== "agent" && canManage(viewer);
    const asked = await dbx.select({ id: adAudiences.id }).from(adAudiences).where(and(isNotNull(adAudiences.askedAt), isNull(adAudiences.archivedAt), ne(adAudiences.state, "removed")));
    const held = (await dbx.execute(sql`
      SELECT h.audience_id AS id, count(*)::int AS n, min(h.held_at) AS since FROM ad_audience_held h
      JOIN ad_audiences a ON a.id = h.audience_id
      WHERE h.let_in_at IS NULL AND a.state IN ('live', 'paused') AND a.archived_at IS NULL
      GROUP BY h.audience_id`)) as unknown as Array<{ id: string; n: number; since: string | Date }>;
    const out: WaitingItem[] = [];
    for (const { id } of asked) {
      const a = await getAudience(dbx, id);
      if (!a?.ask) continue;
      const story = await storyOf(dbx, a);
      out.push({
        kind: "ad_audience",
        id,
        title: a.name,
        detail: a.kind === "companies" ? `Companies of ${a.segment.name}` : `Follows ${a.segment.name}`,
        href: `/ads/${id}`,
        asks: ASKS_FOR[a.ask.for ?? "start"],
        askedBy: a.ask.byId ? { id: a.ask.byId, name: a.ask.by ?? "A person", agent: a.ask.agent } : null,
        askedAt: a.ask.at,
        askedFor: null,
        note: a.ask.note,
        where: where(a, "error" in story ? 0 : story.willSend),
        decide,
      });
    }
    for (const h of held) {
      const a = await getAudience(dbx, h.id);
      if (!a) continue;
      out.push({
        kind: "ad_audience",
        id: `${h.id}:held`,
        title: a.name,
        detail: "People a tool changed now match it",
        href: `/ads/${h.id}#held`,
        asks: h.n === 1 ? "Let 1 person in" : `Let ${h.n.toLocaleString("en-GB")} people in`,
        askedBy: null,
        heldBy: "people a tool changed",
        askedAt: new Date(h.since),
        askedFor: null,
        note: null,
        where: where(a, h.n),
        decide,
        count: h.n,
      });
    }
    const question = (await getAdsSettings(dbx)).questionAsked;
    if (question) {
      const [who] = question.byId ? await dbx.select({ kind: users.kind }).from(users).where(eq(users.id, question.byId)).limit(1) : [];
      out.push({
        kind: "ad_audience",
        id: "question",
        title: "The ads question",
        detail: question.words ? `“${question.words}”` : "The default words back",
        href: "/settings/privacy#question",
        asks: "Change the words",
        askedBy: question.byId ? { id: question.byId, name: question.by ?? "A person", agent: who?.kind === "agent" } : null,
        askedAt: question.at,
        askedFor: null,
        note: null,
        where: "Every form that asks about ads, and the preferences page",
        decide,
      });
    }
    return out;
  },

  // With no audience's story read.
  async counts(dbx: DbOrTx, viewer) {
    const [row] = (await dbx.execute(sql`
      SELECT (SELECT count(*)::int FROM ad_audiences WHERE asked_at IS NOT NULL AND archived_at IS NULL AND state <> 'removed') AS asks,
        (SELECT count(DISTINCT h.audience_id)::int FROM ad_audience_held h JOIN ad_audiences a ON a.id = h.audience_id
          WHERE h.let_in_at IS NULL AND a.state IN ('live', 'paused') AND a.archived_at IS NULL) AS held,
        (SELECT count(*)::int FROM ad_settings WHERE id = 'default' AND question_asked IS NOT NULL AND question_asked_at IS NOT NULL) AS question`)) as unknown as Array<{ asks: number; held: number; question: number }>;
    const n = (row?.asks ?? 0) + (row?.held ?? 0) + (row?.question ?? 0);
    return { waiting: n, decide: viewer.kind !== "agent" && canManage(viewer) ? n : 0 };
  },
};
