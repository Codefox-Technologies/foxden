/**
 * Never sent, never stored, freed when the wrap-up is saved. One byte per side per 100 ms: the meter's fill (0–100),
 * the top bit marking the caller held or you muted. The talk share is computed here only, in the agent's own browser.
 */
import { meterFill, SPEECH_DBFS } from "./levels";

export const REPLAY_STEP_MS = 100;
const REPLAY_CAP_SAMPLES = 4 * 3600 * 10;
const FILL_GAP = 10;
const MARK = 0x80;
const SPEECH = Math.round(meterFill(SPEECH_DBFS) * 100);

export type ReplaySide = { fill: number; mark: boolean };
export interface ReplayData { caller: Uint8Array; you: Uint8Array; length: number; capped: boolean }

export function createReplay(startedAt: number) {
  let caller: Uint8Array | null = new Uint8Array(6000), you: Uint8Array | null = new Uint8Array(6000);
  let length = 0, capped = false;
  const byte = (s: ReplaySide) => (s.mark ? MARK : 0) | Math.max(0, Math.min(100, Math.round(s.fill * 100)));
  const room = (n: number) => {
    if (!caller || !you || n <= caller.length) return;
    const size = Math.min(REPLAY_CAP_SAMPLES, Math.max(n, caller.length * 2));
    const c = new Uint8Array(size), y = new Uint8Array(size);
    c.set(caller.subarray(0, length)); y.set(you.subarray(0, length));
    caller = c; you = y;
  };
  return {
    record(now: number, c: ReplaySide, y: ReplaySide) {
      if (!caller || !you || capped) return;
      const at = Math.floor((now - startedAt) / REPLAY_STEP_MS);
      if (at < 0) return;
      if (at < length) { caller[at] = Math.max(caller[at], byte(c)); you[at] = Math.max(you[at], byte(y)); return; }
      const end = Math.min(at, REPLAY_CAP_SAMPLES);
      room(end + (at < REPLAY_CAP_SAMPLES ? 1 : 0));
      const gap = at - length, lastC = length ? caller[length - 1] : 0, lastY = length ? you[length - 1] : 0;
      for (let i = length; i < end; i++) { caller[i] = gap <= FILL_GAP ? lastC : 0; you[i] = gap <= FILL_GAP ? lastY : 0; }
      if (at >= REPLAY_CAP_SAMPLES) { length = REPLAY_CAP_SAMPLES; capped = true; return; }
      caller[at] = byte(c); you[at] = byte(y);
      length = at + 1;
    },
    data(): ReplayData | null {
      return caller && you ? { caller, you, length, capped } : null;
    },
    free() { caller = you = null; length = 0; },
  };
}
export type Replay = ReturnType<typeof createReplay>;

export interface ReplaySummary {
  durationMs: number;
  /** Your share of the talking, 0–100, or null when nobody talked. */
  youShare: number | null;
  holds: { from: number; ms: number }[];
  mutes: { from: number; ms: number }[];
  heldMs: number;
}

function runs(lane: Uint8Array, length: number) {
  const out: { from: number; ms: number }[] = [];
  for (let i = 0; i < length; i++) {
    if (!(lane[i] & MARK)) continue;
    let j = i;
    while (j < length && lane[j] & MARK) j++;
    out.push({ from: i * REPLAY_STEP_MS, ms: (j - i) * REPLAY_STEP_MS });
    i = j;
  }
  return out;
}

export function replaySummary(d: ReplayData): ReplaySummary {
  let callerTalk = 0, youTalk = 0;
  for (let i = 0; i < d.length; i++) {
    if (d.caller[i] & MARK) continue;
    if ((d.caller[i] & ~MARK) >= SPEECH) callerTalk++;
    if (!(d.you[i] & MARK) && (d.you[i] & ~MARK) >= SPEECH) youTalk++;
  }
  const holds = runs(d.caller, d.length);
  return {
    durationMs: d.length * REPLAY_STEP_MS,
    youShare: callerTalk + youTalk ? Math.round((youTalk / (callerTalk + youTalk)) * 100) : null,
    holds, mutes: runs(d.you, d.length), heldMs: holds.reduce((sum, h) => sum + h.ms, 0),
  };
}

export interface ReplayColumns { caller: number[]; you: number[]; held: boolean[]; muted: boolean[] }
export function replayColumns(d: ReplayData, n: number): ReplayColumns {
  const out: ReplayColumns = { caller: [], you: [], held: [], muted: [] };
  const per = d.length / Math.max(1, n);
  for (let k = 0; k < n; k++) {
    const a = Math.floor(k * per), b = Math.max(a + 1, Math.min(d.length, Math.floor((k + 1) * per)));
    let c = 0, y = 0, held = false, muted = false, count = 0;
    for (let i = a; i < b && i < d.length; i++, count++) {
      c += d.caller[i] & ~MARK; y += d.you[i] & ~MARK;
      held ||= !!(d.caller[i] & MARK); muted ||= !!(d.you[i] & MARK);
    }
    out.caller.push(count ? c / count / 100 : 0); out.you.push(count ? y / count / 100 : 0);
    out.held.push(held); out.muted.push(muted);
  }
  return out;
}

