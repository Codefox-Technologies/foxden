import type { CSSProperties } from "react";
import { TimeAxis, type AxisLane, type AxisMark } from "@/packages/brand/react/Now";
import { axisFraction, type AxisSpan } from "@/packages/brand/react/time-axis";
import type { VersionRow } from "@/lib/pages/queries";
import type { ProposalSummary } from "@/lib/proposals/read";
import { AsOf } from "@/components/LocalTime";
import { axisMonths, placeLabels, versionLanes, versionsLabel } from "./timeline";
import styles from "./history.module.css";

/**
 * Vulpes' instrument (den canon v9, §8; the plan's step 3): a page's versions on the suite's one "now",
 * as the lab's library-document draws it, at the head of the page's history (owner, ruling B). The past
 * is the panel; each version is the accent's square on the date it was made, every one labelled, a label that
 * would sit on its neighbour's dropped to the line below (as the lab staggers them), each a link to its row in the
 * table under it; named versions, AI sessions and suggestions each have their lane, as far as this page's history
 * has them (`versionLanes`). On a phone it fits the screen's width, so the latest end and "now" are always in view.
 */
export function VersionTimeline({ versions, sessions, proposals, now, label }: { versions: VersionRow[]; sessions: Map<number, string>; proposals: ProposalSummary[]; now: Date; label: string }) {
  const { span, lanes } = versionLanes({ versions, sessions, proposals, now: now.getTime() });
  if (!lanes.length) return null;
  const months = axisMonths(span);
  return (
    <div
      // The axis inside is the named region (TimeAxis): naming this wrapper too made two landmarks of one name.
      className={`lib-timeline ${styles.timeline}`}
      style={months.lead ? ({ "--lib-axis-month": JSON.stringify(months.lead) } as CSSProperties) : undefined}
      data-lead-tight={months.tight || undefined}
      data-end-month={months.endMonth || undefined}
    >
      {/* "now" in the screens' one date format (the scope line's "Tue 3 Nov, 07:21"), a real space after its dot. */}
      <TimeAxis label={label} span={span} now={now.getTime()} nowLabel={<>now ·&nbsp;<AsOf at={now} /></>} lanes={lanes.map((lane) => drawn(span, lane))} />
    </div>
  );
}

const day = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

/**
 * Every mark labelled. Walking from the oldest, a label that would start within `LABEL_GAP` of the last one on its
 * line goes to the other line (above the track, then below it), so neighbours never sit on each other; a version
 * with neither line free (several made on one day) is named in the label before it instead ("2 to 11", `placeLabels`).
 * One too near the end of the axis reads to the left of its square. A version's label is a link to its (newest) row.
 */
function drawn(span: AxisSpan, lane: ReturnType<typeof versionLanes>["lanes"][number]): AxisLane {
  const sorted = [...lane.marks].sort((a, b) => a.at - b.at);
  const fractions = sorted.map((m) => axisFraction(span, m.at));
  const places = placeLabels(fractions, LABEL_GAP);
  const versions = lane.id === "versions";
  // Versions too close for either line (several on one day) share their first one's label, "2 to 11".
  const members = new Map<number, number[]>();
  if (versions) places.forEach((p, i) => p.joins !== null && members.set(p.joins, [...(members.get(p.joins) ?? []), i]));
  const marks = sorted.map((m, i): AxisMark => {
    const { line, joins } = places[i]!;
    if (versions && joins !== null) return { at: m.at, tone: m.tone, label: null };
    const place = `${line ? " lib-axis-below" : ""}${fractions[i]! > FLIP_AT ? " lib-axis-flip" : ""}`;
    const group = [i, ...(members.get(i) ?? [])].map((k) => sorted[k]!);
    const first = day.format(group[0]!.at);
    const last = day.format(group[group.length - 1]!.at);
    const when = first === last ? first : `${first} to ${last}`;
    const words = versionsLabel(group.map((g) => Number(g.label)));
    const newest = group[group.length - 1]!.label;
    const text = versions ? <a href={`#version-${newest}`} aria-label={`${group.length > 1 ? "Versions" : "Version"} ${words}, ${when}`}>{words}</a> : m.label;
    return { at: m.at, tone: m.tone, label: <span className={`lib-axis-text${place}`}>{text}</span>, note: when };
  });
  return { id: lane.id, name: lane.name, detail: lane.detail, marks };
}

/** How far apart two labels on one line sit, as a share of the axis: a label is about this wide. */
const LABEL_GAP = 0.11;
/** Past this share of the axis a label reads to the left of its square, so it never runs off the end. */
const FLIP_AT = 0.86;
