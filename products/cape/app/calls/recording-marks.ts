import type { TimelineEvent } from "./types";

/**
 * Offset 0 is the shown segment's `recording.capturing` event. Without it nothing is placed: a guess from "agent joined" would
 * put every mark a few seconds wrong on a recording that starts with the caller alone, as a Telnyx call's does.
 */
interface LineSegment { fromMs: number; toMs: number; kind: "person" | "hold" | "none"; label: string }
export interface RecordingMarks {
  holds: { fromMs: number; toMs: number; cause: string | null }[];
  transfers: { atMs: number; to: string | null }[];
  joins: { atMs: number; who: string | null }[];
  line: LineSegment[];
}

const offset = (at: string, anchor: string) => Date.parse(at) - Date.parse(anchor);

/** Each event's time from the start of the recording, in ms; negative before it, null without an anchor. */
export function eventOffsets(timeline: TimelineEvent[], anchorAt: string | null | undefined): (number | null)[] {
  return timeline.map(e => (anchorAt ? offset(e.at, anchorAt) : null));
}

const LEAVES = new Set(["member.left", "leg.ended", "transfer.external_ended"]);
export const isWarmHandOver = (e: TimelineEvent) => e.type === "transfer.completed" && !!e.detail?.startsWith("warm hand-over");

export function recordingMarks(timeline: TimelineEvent[], anchorAt: string | null | undefined, durationMs: number): RecordingMarks | null {
  if (!anchorAt) return null;
  const clamp = (ms: number) => Math.min(durationMs, Math.max(0, ms));
  const holds: RecordingMarks["holds"] = [], transfers: RecordingMarks["transfers"] = [], joins: RecordingMarks["joins"] = [];
  const present: { key: string; label: string; fromMs: number; toMs: number }[] = [];
  let openHold: { fromMs: number; cause: string | null } | null = null, firstAgent = true;
  for (const e of timeline) {
    const at = offset(e.at, anchorAt), key = e.legId ?? e.who ?? e.type;
    if (e.type === "hold.started" && !openHold) openHold = { fromMs: at, cause: e.cause ?? null };
    if ((e.type === "hold.ended" || e.type === "hold.capped") && openHold) { holds.push({ ...openHold, toMs: at }); openHold = null; }
    if (e.type === "transfer.initiated" || isWarmHandOver(e)) transfers.push({ atMs: at, to: e.who ?? null });
    if (e.type === "member.joined" && (e.legRole === "agent" || e.legRole === "external")) {
      present.push({ key, label: e.who ?? (e.legRole === "agent" ? "Agent" : "Outside party"), fromMs: at, toMs: Infinity });
      if (e.legRole === "agent" && firstAgent) firstAgent = false;
      else joins.push({ atMs: at, who: e.who ?? null });
    }
    if (LEAVES.has(e.type)) { const open = present.find(p => p.key === key && p.toMs === Infinity); if (open) open.toMs = at; }
  }
  if (openHold) holds.push({ ...openHold, toMs: durationMs });
  const clampedHolds = holds.map(h => ({ fromMs: clamp(h.fromMs), toMs: clamp(h.toMs), cause: h.cause })).filter(h => h.toMs > h.fromMs);

  // A hold wins (the caller hears the hold, whoever is still connected); then the most recent person to join who has
  // not left.
  const edges = [...new Set([0, durationMs, ...clampedHolds.flatMap(h => [h.fromMs, h.toMs]),
    ...present.flatMap(p => [clamp(p.fromMs), clamp(p.toMs)])])].sort((a, b) => a - b);
  const line: LineSegment[] = [];
  for (let i = 0; i + 1 < edges.length; i++) {
    const [from, to] = [edges[i], edges[i + 1]], mid = (from + to) / 2;
    const hold = clampedHolds.some(h => h.fromMs <= mid && mid < h.toMs);
    const who = hold ? null : present.filter(p => p.fromMs <= mid && mid < p.toMs).at(-1);
    const piece: LineSegment = hold ? { fromMs: from, toMs: to, kind: "hold", label: "On hold" }
      : who ? { fromMs: from, toMs: to, kind: "person", label: who.label } : { fromMs: from, toMs: to, kind: "none", label: "" };
    const last = line.at(-1);
    if (last && last.kind === piece.kind && last.label === piece.label) last.toMs = to;
    else line.push(piece);
  }
  return {
    holds: clampedHolds,
    transfers: transfers.filter(t => t.atMs >= 0 && t.atMs <= durationMs),
    joins: joins.filter(j => j.atMs >= 0 && j.atMs <= durationMs),
    line,
  };
}

export function agentsInOrder(timeline: TimelineEvent[]): string[] {
  const names: string[] = [];
  for (const e of timeline) if (e.type === "member.joined" && e.legRole === "agent" && e.who && !names.includes(e.who)) names.push(e.who);
  return names;
}

export function agentsLabel(names: string[]): string {
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")}, then ${names.at(-1)}`;
}
