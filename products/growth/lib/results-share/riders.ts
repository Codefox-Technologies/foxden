import { createHash } from "node:crypto";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import type { DbOrTx } from "@/lib/db/client";
import type { ReportChart } from "@/lib/db/schema";
import { tellManagers } from "@/lib/notifications/tell";
import { answerQuestion, answerWords, type Answer } from "@/lib/reports/query";
import { openReport, questionOf } from "@/lib/reports/reports";
import { currentParts, partFp, reportPerson, rideOf } from "@/lib/reports/riders";
import { RIDE_WORDS } from "@/lib/reports/words";
import { cachedFigures, type ShareRow } from "./shares";
import type { SharePeriod } from "./words";

/**
 * The saved reports a shared link carries, as strangers read them. Each is drawn only while its fingerprint is the
 * one a person released, it names nobody (checked again at every draw), and the person who released it may still open
 * it: the answer is worked out with that person's rights, never a manager's by default. Never a key, an id or a link
 * leaves here.
 */

export type PublicAnswer = Pick<Answer, "columns" | "rows" | "other" | "totals" | "compareRange" | "range" | "money">;
export interface SharedReport {
  name: string;
  chart: ReportChart;
  groupBy: string[];
  answer: PublicAnswer;
  words: string[];
}
export interface ShareRiders {
  reports: SharedReport[];
  notes: string[];
}

export const RIDE_TOP = 20;
const BOARD_TOP = 5;
const NONE: ShareRiders = { reports: [], notes: [] };

export const publicAnswer = (a: Answer, top: number): PublicAnswer => ({
  columns: a.columns,
  rows: a.rows.slice(0, top).map((r) => ({ cells: r.cells, ...(r.before ? { before: r.before } : {}) })),
  other: a.other.map((r) => ({ cells: r.cells, groups: r.groups, ...(r.before ? { before: r.before } : {}) })),
  totals: a.totals.map((r) => ({ cells: r.cells })),
  compareRange: a.compareRange,
  range: a.range,
  money: a.money,
});

export async function shareRiders(dbx: DbOrTx, share: ShareRow, period: SharePeriod, now = new Date()): Promise<ShareRiders> {
  if (!share.reportIds.length && !share.boardId) return NONE;
  const keys = [...new Set([...share.reportIds, ...(share.boardId ? [share.boardId] : []), ...Object.keys(share.parts)])];
  const cur = await currentParts(dbx, keys);
  const by = await reportPerson(dbx, share.releasedBy);
  // Kept 5 minutes per link, period, parts and the releaser's rights now: a releaser who no longer manages stops a
  // manager's part at the next draw.
  const parts = keys.map((k) => [k, cur.fps.get(k) ?? null, cur.reports.get(k)?.state ?? cur.boards.get(k)?.state ?? null, cur.reports.get(k)?.ownerId ?? cur.boards.get(k)?.ownerId ?? null]);
  const state = createHash("sha256").update(JSON.stringify([parts, by ? [by.id, by.role, by.kind] : null])).digest("hex").slice(0, 16);
  return cachedFigures(`${share.id}|${share.releasedFingerprint}|${period}|riders|${state}`, () => work(dbx, share, period, cur, by, now));
}

async function work(dbx: DbOrTx, share: ShareRow, period: SharePeriod, cur: Awaited<ReturnType<typeof currentParts>>, by: User | null, now: Date): Promise<ShareRiders> {
  if (!by) return NONE;
  const out: ShareRiders = { reports: [], notes: [] };
  const released = (id: string) => !!share.parts[id] && cur.fps.get(id) === share.parts[id]!.fp;
  // A part only a manager could release draws only while its releaser still is one.
  const allowed = (id: string) => !share.parts[id]?.manager || canManage(by);
  let named = false;
  /** One report as the releaser may show it now, or why not: null for a silent leave (archived, gone, not theirs). */
  const answer = async (id: string, top: number): Promise<SharedReport | "names" | "changed" | null> => {
    if (!allowed(id)) return null;
    const r = await openReport(dbx, by, id);
    if ("error" in r || r.state !== "live") return null;
    if (share.parts[id]?.fp !== partFp(r)) return "changed";
    if (rideOf(r).names) return "names";
    const q = questionOf(r, { period });
    if ("error" in q) return null;
    const a = await answerQuestion(dbx, q, { now, viewer: by });
    if ("error" in a) return null;
    return { name: r.name, chart: r.chart, groupBy: r.groupBy, answer: publicAnswer(a, top), words: answerWords(a) };
  };
  const draw = async (id: string, top: number) => {
    const got = await answer(id, top);
    if (got === "names") {
      out.notes.push(RIDE_WORDS.names);
      named = true;
    } else if (got === "changed") out.notes.push(RIDE_WORDS.changed);
    else if (got) out.reports.push(got);
  };
  for (const id of share.reportIds) await draw(id, RIDE_TOP);
  // Boards are retired; its figure cards showed one total each, never the rows behind it, so those are left out.
  const b = share.boardId ? cur.boards.get(share.boardId) : undefined;
  if (b && b.state === "live" && (!b.ownerId || b.ownerId === by.id) && allowed(b.id)) {
    if (!released(b.id)) out.notes.push(RIDE_WORDS.changed);
    else for (const id of new Set(b.cards.filter((c) => c.kind === "report").map((c) => c.report_id))) if (id && !share.reportIds.includes(id)) await draw(id, BOARD_TOP);
  }
  if (named)
    await tellManagers(dbx, {
      topic: "trouble",
      tone: "warning",
      title: RIDE_WORDS.told(share.name),
      body: RIDE_WORDS.toldBody,
      href: "/results/reports#links",
      groupKey: `results_share_names:${share.id}:${now.toISOString().slice(0, 10)}`,
    });
  return out;
}
