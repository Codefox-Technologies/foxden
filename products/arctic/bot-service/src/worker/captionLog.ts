/**
 * What Meet's live captions said, kept by time.
 *
 * Meet revises the line it is writing in place and scrolls older lines away, so
 * a poll cannot treat each read as new text. `observe` follows a line across
 * polls (same speaker, the new text extends or rewrites the start of the old);
 * a read that matches nothing open starts a new line. A line SETTLES once it has
 * stopped changing or has scrolled off, and is then handed out exactly once. If
 * the speaker carries on in the block after it was handed out, only the new tail
 * becomes a line, so nothing is said twice. Pure: the caller supplies the clock
 * and the reads.
 */

import type { CaptionLine } from "./join/meetCaptions.js";

export interface LoggedCaption {
  id: number;
  speaker: string;
  text: string;
  /** Wall-clock ms the line was first seen. Meet draws a line a beat after it is spoken. */
  firstMs: number;
  /** Wall-clock ms it was last seen changing. */
  lastMs: number;
  /** Handed out by `settle`. */
  emitted: boolean;
}

export interface CaptionLog {
  observe(nowMs: number, lines: readonly CaptionLine[]): void;
  /** Lines that have stopped changing (or scrolled off) and were not handed out yet. */
  settle(nowMs: number, opts?: { force?: boolean }): LoggedCaption[];
  /** Share (0 to 1) of [startMs, endMs] that some caption line was on screen for. */
  coverage(startMs: number, endMs: number): number;
  size(): number;
}

/** A line is final once it has not changed for this long. */
export const CAPTION_SETTLE_MS = 3000;
/** Meet draws a line this long after its first word is spoken; a line's span starts that much earlier. */
export const CAPTION_LAG_MS = 1500;

const words = (s: string): string[] => s.toLowerCase().split(/\s+/).filter(Boolean);

/** The same line, revised: one text extends the other, or they open with the same three words. */
export function sameLine(a: string, b: string): boolean {
  const x = a.toLowerCase();
  const y = b.toLowerCase();
  if (x.startsWith(y) || y.startsWith(x)) return true;
  const wa = words(a);
  const wb = words(b);
  const n = Math.min(3, wa.length, wb.length);
  if (n < 3) return false;
  return wa.slice(0, n).join(" ") === wb.slice(0, n).join(" ");
}

/** A block on screen: its whole text, and the line that carries what of it is not out yet. */
interface Block {
  speaker: string;
  full: string;
  /** Characters of `full` already handed out (or superseded) before `line` began. */
  base: number;
  line: LoggedCaption;
}

export function createCaptionLog(opts: { maxLines?: number } = {}): CaptionLog {
  // A 4 h call stays small, but the log is bounded anyway: the oldest go first.
  const maxLines = opts.maxLines ?? 5000;
  const lines: LoggedCaption[] = [];
  let nextId = 0;
  // The blocks on screen at the last read, oldest first.
  let open: Block[] = [];

  const add = (speaker: string, text: string, nowMs: number): LoggedCaption => {
    const line: LoggedCaption = { id: nextId++, speaker, text, firstMs: nowMs, lastMs: nowMs, emitted: false };
    lines.push(line);
    return line;
  };

  return {
    observe(nowMs, read) {
      const next: Block[] = [];
      for (const raw of read) {
        const text = raw.text.trim();
        if (!text) continue;
        const block = open.find((b) => !next.includes(b) && b.speaker === raw.speaker && sameLine(b.full, text));
        if (!block) {
          next.push({ speaker: raw.speaker, full: text, base: 0, line: add(raw.speaker, text, nowMs) });
          continue;
        }
        next.push(block);
        if (text === block.full) continue;
        if (!block.line.emitted) {
          // Still being written: the line follows the block, minus what an
          // earlier line already carried.
          block.line.text = text.slice(block.base).trim();
          block.line.lastMs = nowMs;
        } else {
          // The line already went out. If the block carried on at a word
          // boundary (Meet may add the full stop to the old words in the same
          // update), only what is new is a new line; "Friday" to "Fridays" or
          // a stop added on its own is a rewrite, and what was said stands.
          const rest = text.toLowerCase().startsWith(block.full.toLowerCase()) ? text.slice(block.full.length) : "";
          const tail = /^[.,!?;:]*\s/.test(rest) ? rest.replace(/^[.,!?;:]*/, "").trim() : "";
          if (tail) {
            block.base = block.full.length;
            block.line = add(raw.speaker, tail, nowMs);
          } else {
            block.base = text.length;
          }
        }
        block.full = text;
      }
      open = next;
      if (lines.length > maxLines) lines.splice(0, lines.length - maxLines);
    },
    settle(nowMs, o = {}) {
      const onScreen = new Set(open.map((b) => b.line.id));
      const out: LoggedCaption[] = [];
      for (const l of lines) {
        if (l.emitted) continue;
        if (o.force || !onScreen.has(l.id) || nowMs - l.lastMs >= CAPTION_SETTLE_MS) {
          l.emitted = true;
          out.push({ ...l });
        }
      }
      return out;
    },
    coverage(startMs, endMs) {
      const span = endMs - startMs;
      if (span <= 0) return 0;
      const spans = lines
        .map((l) => [Math.max(startMs, l.firstMs - CAPTION_LAG_MS), Math.min(endMs, Math.max(l.lastMs, l.firstMs + 1000))] as const)
        .filter(([a, b]) => b > a)
        .sort((x, y) => x[0] - y[0]);
      let covered = 0;
      let cursor = startMs;
      for (const [a, b] of spans) {
        const from = Math.max(a, cursor);
        if (b > from) {
          covered += b - from;
          cursor = b;
        }
      }
      return Math.min(1, covered / span);
    },
    size: () => lines.length,
  };
}

export interface CaptionPollOptions {
  log: CaptionLog;
  /** One read of the lines on screen; null when it could not be read. */
  read: () => Promise<{ lines: readonly CaptionLine[] } | null>;
  signal: AbortSignal;
  intervalMs?: number;
  now?: () => number;
}

/** Poll the captions into the log until the signal fires. Never throws. */
export async function pollCaptions(opts: CaptionPollOptions): Promise<void> {
  const now = opts.now ?? Date.now;
  const interval = opts.intervalMs ?? 700;
  while (!opts.signal.aborted) {
    try {
      const read = await opts.read();
      if (read) opts.log.observe(now(), read.lines);
    } catch {
      // A missed read is one missed poll.
    }
    await new Promise<void>((resolve) => {
      const t = setTimeout(resolve, interval);
      opts.signal.addEventListener(
        "abort",
        () => {
          clearTimeout(t);
          resolve();
        },
        { once: true },
      );
    });
  }
}
