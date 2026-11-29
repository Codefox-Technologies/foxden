import { axisFraction, axisTicks, type AxisSpan } from "@/packages/brand/react/time-axis";
import type { VersionRow } from "@/lib/pages/queries";
import type { ProposalSummary } from "@/lib/proposals/read";

/**
 * The headless half of the version timeline (VersionTimeline.tsx): its span and its lanes from a page of
 * history. Times are epoch milliseconds and `now` is passed in, so nothing here reads the clock.
 *
 * - **Versions:** every version shown, the accent's square on the day it was made; one that holds a
 *   credential (for a reader who may know) is urgent, the one mark here someone must act on.
 * - **Named:** the named versions, by name, when some but not all are named.
 * - **AI sessions:** each AI session that wrote versions shown here, at its first.
 * - **Suggestions:** each suggestion made in the span: waiting for review needs doing; accepted is plain;
 *   turned down, withdrawn or left behind is done (the grey mark).
 */

export type TimelineMark = { at: number; label: string; tone: "plain" | "urgent" | "attention" | "done" };
export type TimelineLane = { id: string; name: string; detail: string; marks: TimelineMark[] };

const DAY = 86_400_000;
const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function versionLanes({ versions, sessions, proposals, now }: { versions: readonly Pick<VersionRow, "number" | "createdAt" | "name" | "credentialFlagged">[]; sessions: ReadonlyMap<number, string>; proposals: readonly Pick<ProposalSummary, "createdAt" | "status" | "proposer">[]; now: number }): { span: AxisSpan; lanes: TimelineLane[] } {
  if (!versions.length) return { span: { start: now - DAY, end: now + DAY }, lanes: [] };
  const times = versions.map((v) => v.createdAt.getTime());
  const first = Math.min(...times);
  const width = Math.max(now - first, 2 * DAY);
  const span = { start: first - width * 0.04, end: now + Math.max(width * 0.06, DAY / 2) };
  const inSpan = (at: number) => at >= span.start && at <= span.end;
  const lanes: TimelineLane[] = [];

  lanes.push({
    id: "versions",
    name: "Versions",
    detail: count(versions.length, "version", "versions"),
    marks: versions.map((v) => ({ at: v.createdAt.getTime(), label: String(v.number), tone: v.credentialFlagged ? "urgent" : "plain" })),
  });

  const named = versions.filter((v) => v.name);
  if (named.length && named.length < versions.length)
    lanes.push({ id: "named", name: "Named", detail: count(named.length, "named version", "named versions"), marks: named.map((v) => ({ at: v.createdAt.getTime(), label: v.name!, tone: "plain" })) });

  const bySession = new Map<string, Array<Pick<VersionRow, "number" | "createdAt">>>();
  for (const v of versions) {
    const id = sessions.get(v.number);
    if (id) bySession.set(id, [...(bySession.get(id) ?? []), v]);
  }
  if (bySession.size)
    lanes.push({
      id: "sessions",
      name: "AI sessions",
      detail: count(bySession.size, "session", "sessions"),
      marks: [...bySession.values()].map((vs) => {
        const numbers = vs.map((v) => v.number).sort((a, b) => a - b);
        const label = numbers.length === 1 ? `Version ${numbers[0]}` : `Versions ${numbers[0]} to ${numbers[numbers.length - 1]}`;
        return { at: Math.min(...vs.map((v) => v.createdAt.getTime())), label, tone: "plain" as const };
      }),
    });

  const made = proposals.filter((p) => inSpan(p.createdAt.getTime()));
  if (made.length) {
    const waiting = made.filter((p) => p.status === "open").length;
    lanes.push({
      id: "suggestions",
      name: "Suggestions",
      detail: waiting ? `${count(made.length, "suggestion", "suggestions")}, ${waiting} waiting` : count(made.length, "suggestion", "suggestions"),
      marks: made.map((p) => ({
        at: p.createdAt.getTime(),
        label: p.proposer.name,
        tone: p.status === "open" ? "attention" : p.status === "accepted" || p.status === "partly-accepted" ? "plain" : "done",
      })),
    });
  }
  return { span, lanes };
}

const month = new Intl.DateTimeFormat("en-GB", { month: "short", timeZone: "UTC" });

/**
 * The axis names a month only at its first day, so an axis that starts mid-month would begin on a bare "28". Its
 * first day tick, when it comes before any month's first day, also says its month ("28 Sept"; a phone, which keeps
 * only the months, shows the month alone there unless the next month's first day is too near: `tight`). A month's
 * first day near the axis' end reads to the left of its tick on a phone (`endMonth`), so it never runs off the card.
 */
export function axisMonths(span: AxisSpan): { lead: string | null; tight: boolean; endMonth: boolean } {
  const ticks = axisTicks(span);
  const first = ticks[0];
  const major = ticks.find((t) => t.major);
  const lead = first && !first.major ? month.format(first.at) : null;
  const tight = !!lead && !!major && major.at - first!.at < 4 * DAY;
  const last = ticks[ticks.length - 1];
  return { lead, tight, endMonth: !!last?.major && axisFraction(span, last.at) > 0.85 };
}

/** Where one label of a lane goes: the line (0 above the track, 1 below it), and the label it joins when it has none of its own. */
export type LabelPlace = { line: 0 | 1; joins: number | null };

/**
 * Places a lane's labels, given each mark's place on the axis (a share of it, oldest first) and how wide a label is
 * (`gap`, the same share). A label goes on the line above the track when the last one there is far enough behind it,
 * else on the line below. When both lines are still taken, as when several versions share a day, it has no label of
 * its own and joins the label most recently started ("2 to 11"), so no two labels are ever drawn on one another.
 */
export function placeLabels(at: readonly number[], gap: number): LabelPlace[] {
  const lastOn: Array<{ f: number; i: number }> = [{ f: -Infinity, i: -1 }, { f: -Infinity, i: -1 }];
  return at.map((f, i) => {
    for (const line of [0, 1] as const) {
      if (f - lastOn[line]!.f >= gap) {
        lastOn[line] = { f, i };
        return { line, joins: null };
      }
    }
    const line = lastOn[0]!.i > lastOn[1]!.i ? 0 : 1;
    return { line, joins: lastOn[line]!.i };
  });
}

/** The words of a label that stands for several versions: a run reads "2 to 11", anything else is listed. */
export function versionsLabel(numbers: readonly number[]): string {
  const run = numbers.every((n, i) => i === 0 || n === numbers[i - 1]! + 1);
  return numbers.length > 2 && run ? `${numbers[0]} to ${numbers[numbers.length - 1]}` : numbers.join(", ");
}
