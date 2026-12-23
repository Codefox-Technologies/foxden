/**
 * Meet revises the line it is writing in place and scrolls older ones away, so a poll must not treat each read
 * as new text. A line settles once it stops changing or scrolls off, and is handed out exactly once; if its
 * block carries on, only the new tail becomes a line.
 */

import type { CaptionLine } from "./join/meetCaptions.js";

interface LoggedCaption {
  id: number;
  speaker: string;
  text: string;
  /** Wall-clock ms; Meet draws a line a moment after it is spoken. */
  firstMs: number;
  lastMs: number;
  emitted: boolean;
}

export interface CaptionLog {
  observe(nowMs: number, lines: readonly CaptionLine[]): void;
  settle(nowMs: number, opts?: { force?: boolean }): LoggedCaption[];
  /** 0 to 1. */
  coverage(startMs: number, endMs: number): number;
  size(): number;
}

export const CAPTION_SETTLE_MS = 3000;
/** Meet draws a line this long after its first word, so a line's span starts that much earlier. */
export const CAPTION_LAG_MS = 1500;

const words = (s: string): string[] => s.toLowerCase().split(/\s+/).filter(Boolean);

/** One text extends the other, or they open with the same three words. */
function sameLine(a: string, b: string): boolean {
  const x = a.toLowerCase();
  const y = b.toLowerCase();
  if (x.startsWith(y) || y.startsWith(x)) return true;
  const wa = words(a);
  const wb = words(b);
  const n = Math.min(3, wa.length, wb.length);
  if (n < 3) return false;
  return wa.slice(0, n).join(" ") === wb.slice(0, n).join(" ");
}

interface Block {
  speaker: string;
  full: string;
  /** Characters of `full` handed out, or superseded, before `line` began. */
  base: number;
  line: LoggedCaption;
}

export function createCaptionLog(opts: { maxLines?: number } = {}): CaptionLog {
  // A bound; the oldest go first.
  const maxLines = opts.maxLines ?? 5000;
  const lines: LoggedCaption[] = [];
  let nextId = 0;
  // Oldest first.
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
          // Still being written: the block's text, minus what an earlier line carried.
          block.line.text = text.slice(block.base).trim();
          block.line.lastMs = nowMs;
        } else {
          // The line already went out. If the block carried on at a word boundary only the new part is a line; "Friday"
          // to "Fridays", or a full stop added, is a rewrite and what was said stands.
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
  /** Null when it could not be read. */
  read: () => Promise<{ lines: readonly CaptionLine[] } | null>;
  signal: AbortSignal;
  intervalMs?: number;
  now?: () => number;
}

/** Never throws. */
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
