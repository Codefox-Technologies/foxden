import { sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { count, figure } from "@/lib/audience/words";
import type { CampaignRow } from "./campaigns";
import { campaignResults, type CampaignResults, type LinkResult, type Outcomes, type Timeline } from "./results";
import { onlyCampaigns } from "./only";

/**
 * Every word comes from fixed rules over the figures, never from a model. Clicks lead and opens are always "at
 * least": a proxy or scanner fetches the picture too.
 */

/** "one in three", "about half": a share in plain words, or a percent when no simple fraction is near. */
export function shareWords(share: number): string {
  if (share <= 0) return "nobody";
  if (share >= 0.97) return "nearly everyone";
  const simple: Array<[number, string]> = [
    [1 / 10, "one in ten"],
    [1 / 8, "one in eight"],
    [1 / 6, "one in six"],
    [1 / 5, "one in five"],
    [1 / 4, "one in four"],
    [1 / 3, "one in three"],
    [2 / 5, "two in five"],
    [1 / 2, "about half"],
    [3 / 5, "three in five"],
    [2 / 3, "two in three"],
    [3 / 4, "three in four"],
    [4 / 5, "four in five"],
    [9 / 10, "nine in ten"],
  ];
  const [value, words] = simple.reduce((best, s) => (Math.abs(s[0] - share) < Math.abs(best[0] - share) ? s : best));
  // Close enough to read as that fraction (within a tenth of it), else the exact percent.
  return Math.abs(value - share) <= value * 0.12 ? words : `${Math.round(share * 100)}%`;
}

export function storyHeadline(input: { tracked: boolean; outcomes: Outcomes; links: readonly LinkResult[] }): string {
  const o = input.outcomes;
  if (!input.tracked) return `It went to ${count(o.sent, "person", "people")}. Opens and clicks were not tracked for this send.`;
  if (o.sent === 0) return "Nothing has gone yet.";
  const opened = o.opened.share;
  const openWords = opened === null || o.opened.n === 0 ? null : `at least ${shareWords(opened)} opened it`;
  const counted = input.links.filter((l) => !l.untracked && l.clicks > 0);
  const total = counted.reduce((n, l) => n + l.clicks, 0);
  const top = counted.length > 1 ? [...counted].sort((a, b) => b.clicks - a.clicks)[0]! : null;
  const topWords = top && total > 0 && top.clicks / total > 0.5 ? (top.words || new URL(top.destination, "https://x.invalid").host) : null;
  if (o.clicked.n === 0) return openWords ? `Nobody has clicked yet, and ${openWords}.` : "Nobody has clicked yet, and no open is recorded.";
  const clicked = `${count(o.clicked.n, "person", "people")} clicked`;
  const first = topWords ? `${clicked}, most of them on ${topWords}.` : `${clicked}.`;
  return openWords ? `${first} ${capital(openWords)}.` : first;
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** `neither` counts every copy handed over with no click and no open, so the ones it reached are the rest. */
export function storyPeople(o: Outcomes): { clicked: number; opened: number; notYet: number } {
  const reached = Math.max(0, o.sent - o.neither);
  const clicked = Math.min(o.clicked.n, reached);
  return { clicked, opened: Math.max(0, reached - clicked), notYet: Math.max(0, o.delivered.n - reached) };
}

/**
 * The middle part counts openers who did not click, so it is "Opened, no click" and the legend's three parts add up;
 * "Opened, at least" is every opener, clickers among them.
 */
export function storyLegend(o: Outcomes): { keyLabels: { clicked: string; opened: string; notYet: string }; peopleLabel: string } {
  const p = storyPeople(o);
  return {
    keyLabels: { clicked: "Clicked", opened: "Opened, no click", notYet: "No click or open yet" },
    peopleLabel: `${figure(o.delivered.n)} people it was delivered to: ${figure(p.clicked)} clicked, ${figure(p.opened)} opened without a click, ${figure(p.notYet)} with no click or recorded open yet`,
  };
}

export interface SendFigures {
  /** Opened at least, of delivered (0 to 1), or null with nothing delivered or no tracking. */
  opened: number | null;
  clicked: number | null;
  unsubscribed: number;
  delivered: number | null;
  bounced: number;
}

export function figuresOf(r: Pick<CampaignResults, "tracked" | "outcomes">): SendFigures {
  const o = r.outcomes;
  return {
    opened: r.tracked ? o.opened.share : null,
    clicked: r.tracked ? o.clicked.share : null,
    unsubscribed: o.unsubscribed.n,
    delivered: o.delivered.share,
    bounced: o.bounced.n,
  };
}

/** Each over the sends that have the figure; null where none has it. */
export function usualOf(earlier: readonly SendFigures[]): { opened: number | null; clicked: number | null; unsubscribed: number | null; delivered: number | null; bounced: number | null; sends: number } {
  const mean = (values: Array<number | null>) => {
    const known = values.filter((v): v is number => v !== null);
    return known.length ? known.reduce((a, b) => a + b, 0) / known.length : null;
  };
  return {
    opened: mean(earlier.map((e) => e.opened)),
    clicked: mean(earlier.map((e) => e.clicked)),
    unsubscribed: mean(earlier.map((e) => e.unsubscribed)),
    delivered: mean(earlier.map((e) => e.delivered)),
    bounced: mean(earlier.map((e) => e.bounced)),
    sends: earlier.length,
  };
}

/** Averaged over the sends that reached each step (they are cumulative). */
export function usualTimeline(earlier: readonly Timeline[], steps: number): number[] {
  return Array.from({ length: steps }, (_, i) => {
    const at = earlier.map((t) => t.opened[Math.min(i, t.opened.length - 1)]).filter((v): v is number => v !== undefined);
    return at.length ? Math.round((at.reduce((a, b) => a + b, 0) / at.length) * 10) / 10 : 0;
  });
}

export async function earlierSends(dbx: DbOrTx, campaign: CampaignRow, limit = 4): Promise<CampaignResults[]> {
  if (!campaign.startedAt) return [];
  const rows = (await dbx.execute(sql`
    SELECT * FROM campaigns c
    WHERE c.frozen IS NOT NULL AND c.state IN ('sent', 'sending', 'paused', 'cancelled') AND c.id <> ${campaign.id}
      AND c.started_at < ${campaign.startedAt.toISOString()} AND ${onlyCampaigns("c")}
    ORDER BY c.started_at DESC LIMIT ${limit}`)) as unknown as Array<Record<string, unknown>>;
  const ids = rows.map((r) => String(r.id));
  if (!ids.length) return [];
  const { getCampaign } = await import("./campaigns");
  const found = await Promise.all(ids.map((id) => getCampaign(dbx, id)));
  const results = await Promise.all(found.filter((c): c is CampaignRow => Boolean(c)).map((c) => campaignResults(dbx, c)));
  return results.filter((r): r is CampaignResults => Boolean(r));
}

/** How long a reader typically took to open it (the median of first opens after it started), in minutes; null with none. */
export async function typicalMinutesToOpen(dbx: DbOrTx, campaign: CampaignRow): Promise<number | null> {
  if (!campaign.startedAt) return null;
  const [row] = (await dbx.execute(sql`
    SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM first_opened_at - ${campaign.startedAt.toISOString()}::timestamptz)) / 60 AS minutes
    FROM campaign_recipients WHERE campaign_id = ${campaign.id} AND first_opened_at IS NOT NULL`)) as unknown as Array<{ minutes: number | string | null }>;
  return row?.minutes == null ? null : Math.max(0, Math.round(Number(row.minutes)));
}

export async function openedMoreThanOnce(dbx: DbOrTx, campaignId: string): Promise<number> {
  const [row] = (await dbx.execute(sql`SELECT count(*)::int AS n FROM campaign_recipients WHERE campaign_id = ${campaignId} AND opens > 1`)) as unknown as Array<{ n: number }>;
  return Number(row?.n ?? 0);
}

export function minutesWords(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h < 24) return m ? `${h} h ${m} min` : `${h} h`;
  const d = Math.floor(h / 24);
  const rest = h % 24;
  return `${d} ${d === 1 ? "day" : "days"}${rest ? ` ${rest} h` : ""}`;
}
