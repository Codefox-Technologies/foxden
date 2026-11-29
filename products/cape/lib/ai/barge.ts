import { clockToFileMs, type Splice } from "./audio";

/**
 * 5e review M7: when a lead may have been heard by the customer. A barging lead speaks on channel 2 with the agent, and
 * a mixed lane cannot say which of them spoke — so the transcript and the summary say when a lead could be heard
 * instead of filing her words under the agent. Pure; the trail is read from the supervision rows and their events
 * (`lib/calls/transcript.ts`, `bargeSpansFor`).
 *
 * Conservative, as the banner is (third review M-3): a stretch opens at the earliest she could be heard — the Barge
 * she asked once in the room, her join in barge, a read that found her in barge or unmuted with no `coaching` (N5's
 * unknown) — and closes only when a read proves her quiet (listen or whisper) with no Barge of hers still asked (a
 * late Barge may yet land, C1), or when her leg ends, else at the end of the file. The supervision's own end closes
 * nothing: her leg is muted after it, and stays up until that is proven (M-2).
 */
export interface SupervisionTrail {
  supervisionId: string;
  leadUserId: string;
  /** When her leg ended, if it has. */
  legEndedAt: string | null;
  /** The supervision's events in log order: `at` is the provider's time where there is one, else ours. */
  events: { type: string; at: string; payload: Record<string, unknown> }[];
}
export interface BargeSpan { fromMs: number; toMs: number; leadUserId: string }

const quiet = (mode: unknown) => mode === "listen" || mode === "whisper";

/**
 * Each lead's stretches on the file's clock: placed by the segment's `recording.capturing` (as holds are), moved back
 * past any gap the provider cut out, clamped to the file. With no anchor nothing can be placed, but a barge is still
 * said: over the whole file. Ordered by start.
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
