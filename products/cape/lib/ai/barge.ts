import { clockToFileMs, type Splice } from "./audio";

/**
 * When a lead may have been heard by the customer. She speaks on channel 2 with the agent, and a mixed lane cannot say which of them
 * spoke, so the transcript says when a lead could be heard. Conservative: a stretch opens at the earliest she could be heard, and
 * closes only when a read proves her quiet with no Barge of hers still asked, or when her leg ends. The supervision's own end
 * closes nothing: her leg stays up until it is proven muted.
 */
export interface SupervisionTrail {
  supervisionId: string;
  leadUserId: string;
  legEndedAt: string | null;
  /** The supervision's events in log order: `at` is the provider's time where there is one, else ours. */
  events: { type: string; at: string; payload: Record<string, unknown> }[];
}
export interface BargeSpan { fromMs: number; toMs: number; leadUserId: string }

const quiet = (mode: unknown) => mode === "listen" || mode === "whisper";

/**
 * On the file's clock, moved back past any gap the provider cut out. With no anchor a barge is still said: over the
 * whole file.
 */
export function bargeSpansInFile(trails: SupervisionTrail[], anchorAt: string | null, durationMs: number, splices: Splice[] = []): BargeSpan[] {
  const out: BargeSpan[] = [];
  for (const t of trails) {
    const clock: { from: number; to: number }[] = [];
    let joined = false, asked: unknown = null, open: number | null = null;
    const start = (ms: number) => { if (open === null) open = ms; };
    const stop = (ms: number) => { if (open !== null) { clock.push({ from: open, to: ms }); open = null; } };
    for (const e of t.events) {
      const ms = Date.parse(e.at), p = e.payload;
      if (e.type === "supervision.started") asked = p.mode;
      else if (e.type === "supervision.joined") { joined = true; asked = p.mode ?? asked; if (asked === "barge") start(ms); }
      else if (e.type === "supervision.mode_changed") { asked = p.to; if (asked === "barge" && joined) start(ms); }
      else if (e.type === "supervision.ended") asked = null;
      else if (e.type === "supervision.mode_applied") { if (p.mode === "barge") start(ms); else if (quiet(p.mode) && asked !== "barge") stop(ms); }
      else if (e.type === "supervision.mode_observed") {
        if (p.to === "barge" || p.to === null) start(ms);
        else if (quiet(p.to) && asked !== "barge") stop(ms);
      }
    }
    if (open !== null) stop(t.legEndedAt ? Date.parse(t.legEndedAt) : Infinity);
    if (!clock.length) continue;
    if (!anchorAt) { out.push({ fromMs: 0, toMs: durationMs, leadUserId: t.leadUserId }); continue; }
    const anchor = Date.parse(anchorAt);
    const place = (ms: number) => Math.min(durationMs, Math.max(0, ms === Infinity ? durationMs : clockToFileMs(ms - anchor, splices)));
    for (const s of clock) {
      const span = { fromMs: place(s.from), toMs: place(s.to), leadUserId: t.leadUserId };
      if (span.toMs > span.fromMs) out.push(span);
    }
  }
  return out.sort((a, b) => a.fromMs - b.fromMs);
}
