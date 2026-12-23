import type { CallTranscript } from "@/lib/ai/draft-types";

/** Utterance times are offsets into the stored file, the same clock as the player's, so no anchor is needed. */
export interface Line { index: number; lane: "customer" | "agent"; startMs: number; endMs: number; text: string;
  /** The mixed lane cannot tell which of them it was. */
  sharedWith?: string }
export type Span = { kind: "hold" | "paused"; fromMs: number; toMs: number | null } | { kind: "barge"; fromMs: number; toMs: number; lead: string };
export type Row = { kind: "line"; line: Line } | Span;

export function mergeLanes(lanes: CallTranscript["transcript"]["lanes"], barges: CallTranscript["barges"] = []): Line[] {
  const all = lanes.flatMap(l => l.lines.map((x, i) => ({ lane: l.role, startMs: x.startMs, endMs: x.endMs, text: x.text, order: l.channel * 1e6 + i })));
  all.sort((a, b) => a.startMs - b.startMs || a.order - b.order);
  return all.map(({ order: _order, ...l }, index) => {
    const lead = l.lane === "agent" ? barges.find(b => l.startMs < b.toMs && l.endMs > b.fromMs)?.lead : undefined;
    return lead === undefined ? { ...l, index } : { ...l, index, sharedWith: lead };
  });
}

export function rowsOf(lines: Line[], spans: Span[]): Row[] {
  const rows: Row[] = [], pending = [...spans].sort((a, b) => a.fromMs - b.fromMs);
  for (const line of lines) {
    while (pending.length && pending[0].fromMs <= line.startMs) rows.push(pending.shift()!);
    rows.push({ kind: "line", line });
  }
  return [...rows, ...pending];
}

export function activeIndex(lines: Pick<Line, "startMs">[], ms: number | null): number {
  if (ms === null || !lines.length || ms < lines[0].startMs) return -1;
  let lo = 0, hi = lines.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (lines[mid].startMs <= ms) lo = mid; else hi = mid - 1;
  }
  return lo;
}

export function findLines(lines: Pick<Line, "text">[], query: string): number[] {
  const q = query.trim().toLowerCase();
  if (q.length < 2) return [];
  return lines.flatMap((l, i) => (l.text.toLowerCase().includes(q) ? [i] : []));
}

export function parts(text: string, query: string): { text: string; kind: "plain" | "removed" | "match" }[] {
  const q = query.trim();
  const out: { text: string; kind: "plain" | "removed" | "match" }[] = [];
  for (const [i, piece] of text.split(/(\[number removed\])/).entries()) {
    if (!piece) continue;
    if (i % 2 === 1) { out.push({ text: piece, kind: "removed" }); continue; }
    if (q.length < 2) { out.push({ text: piece, kind: "plain" }); continue; }
    const lower = piece.toLowerCase(), needle = q.toLowerCase();
    let from = 0;
    for (let at = lower.indexOf(needle); at !== -1; at = lower.indexOf(needle, from)) {
      if (at > from) out.push({ text: piece.slice(from, at), kind: "plain" });
      out.push({ text: piece.slice(at, at + q.length), kind: "match" });
      from = at + q.length;
    }
    if (from < piece.length) out.push({ text: piece.slice(from), kind: "plain" });
  }
  return out;
}
