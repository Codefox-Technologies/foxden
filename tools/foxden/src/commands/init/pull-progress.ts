/** `docker compose pull --progress plain`, read into a number (UX plan §4.1, §10 D-C). The pull is the longest wait in
 * an install and was the least drawn; `--progress plain` writes one line per event, carrying what a bar needs:
 *      4f4fb700ef54 Downloading [=====>           ]  12.3MB/45.6MB   ·  app Pulled  ·  c1d9b7a2e0f3 Already exists
 * Three tiers: bytes once a layer prints a `cur/total`, else the layer count, else the service count. Docker's sizes
 * are decimal (its `units.HumanSize`), and `Already exists` prints no size, so it settles a layer and counts no bytes.
 * SECURITY: every byte came from the box. Chunks pass through the stateful `escapeFilter()` BEFORE any line is read,
 * so an image name carrying OSC 52 reaches neither the label nor the clipboard. Totals are clamped (a layer over
 * `MAX_LAYER_BYTES` is a broken line, not a 40 TB image; `done` never exceeds `total`) and the layer table is capped
 * at `MAX_LAYERS` distinct ids, so memory cannot grow while the box talks.
 * Pure: a closure over its own state, fed chunks, answering a snapshot or null when nothing changed. No I/O, no clock. */

import { escapeFilter } from "../../term/untrusted.ts";

export interface PullProgress {
  done: number;
  total: number;
  unit: "bytes" | "count";
  /** `pulling app, worker`: the services still coming in, or `pulled`. */
  label: string;
}

/** A layer id in Compose's progress lines: the short digest, 12 hex. */
const LAYER_ID = /^[0-9a-f]{12}$/;
/** `12.3MB/45.6MB`: Docker's decimal sizes. */
const SIZES = /(\d+(?:\.\d+)?)\s*(B|kB|KB|MB|GB|TB)\/(\d+(?:\.\d+)?)\s*(B|kB|KB|MB|GB|TB)/;
const UNIT: Record<string, number> = { B: 1, kB: 1e3, KB: 1e3, MB: 1e6, GB: 1e9, TB: 1e12 };
/** No layer is a terabyte: above this the number is a bad parse or a lying box, and must not size the meter. */
const MAX_LAYER_BYTES = 1e12;
/** No image has this many layers (the format allows 127). Above it, new ids are not remembered. */
const MAX_LAYERS = 4096;
/** The most of an unfinished line held between chunks: 64 KiB with no line break is not Compose's progress. */
const MAX_HELD = 64 * 1024;

/** The words Compose puts after a service name; anything else on a non-layer line is ignored. */
const SERVICE_STATUS = new Set(["Pulling", "Pulled", "Skipped", "Error", "Warning"]);

interface Layer {
  total: number | null;
  current: number;
  settled: boolean;
}

function bytes(n: string, unit: string): number {
  return Number(n) * (UNIT[unit] ?? 0);
}

export function pullProgressParser(): (chunk: string) => PullProgress | null {
  const filter = escapeFilter();
  const layers = new Map<string, Layer>();
  const services = new Map<string, "pulling" | "pulled">();
  let held = "";

  const layer = (id: string): Layer => {
    let l = layers.get(id);
    if (!l) {
      l = { total: null, current: 0, settled: false };
      // Past the cap: read, never kept.
      if (layers.size < MAX_LAYERS) layers.set(id, l);
    }
    return l;
  };

  /** Read one line; true when it moved the state. */
  const line = (raw: string): boolean => {
    const text = raw.trim();
    // A TTY-style header, or nothing: not an event.
    if (text === "" || text.startsWith("[+]")) return false;
    const m = /^(\S+?):?\s+(.*)$/.exec(text);
    if (!m) return false;
    const id = m[1]!;
    const status = m[2]!.trim();

    if (LAYER_ID.test(id)) {
      const l = layer(id);
      if (status.startsWith("Downloading")) {
        const s = SIZES.exec(status);
        if (s) {
          const total = bytes(s[3]!, s[4]!);
          const current = bytes(s[1]!, s[2]!);
          if (Number.isFinite(total) && total > 0 && total <= MAX_LAYER_BYTES) {
            l.total = total;
            l.current = Math.min(Math.max(0, current), total);
          }
        }
      } else if (
        status.startsWith("Download complete") ||
        status.startsWith("Pull complete") ||
        status.startsWith("Already exists")
      ) {
        l.settled = true;
        if (l.total !== null) l.current = l.total;
      } else if (status.startsWith("Extracting")) {
        // Extraction follows a complete download; the bytes are in.
        if (l.total !== null) l.current = l.total;
      }
      return true;
    }

    const word = status.split(/\s+/)[0] ?? "";
    if (!SERVICE_STATUS.has(word)) return false;
    if (word === "Pulling") services.set(id, "pulling");
    else if (word === "Pulled" || word === "Skipped") services.set(id, "pulled");
    return true;
  };

  const snapshot = (): PullProgress | null => {
    const pending = [...services.entries()].filter(([, s]) => s === "pulling").map(([name]) => name);
    const label = services.size > 0 && pending.length === 0 ? "pulled" : `pulling${pending.length ? ` ${pending.join(", ")}` : ""}`;

    const sized = [...layers.values()].filter((l) => l.total !== null);
    if (sized.length > 0) {
      const total = sized.reduce((n, l) => n + l.total!, 0);
      const done = Math.min(total, sized.reduce((n, l) => n + l.current, 0));
      return { done, total, unit: "bytes", label };
    }
    if (layers.size > 0) {
      const done = [...layers.values()].filter((l) => l.settled).length;
      return { done: Math.min(done, layers.size), total: layers.size, unit: "count", label };
    }
    if (services.size > 0) {
      return { done: Math.min(services.size - pending.length, services.size), total: services.size, unit: "count", label };
    }
    return null;
  };

  return (chunk) => {
    // Compose writes `\n` on a pipe, `\r\n` through a pty, and some Docker versions redraw a layer with a bare `\r`.
    // The filter drops a lone CR (untrusted.ts, audit 17 §F5), so CRs become line endings BEFORE it: otherwise a
    // CR-delimited stream was one line that never ended.
    const text = held + filter(chunk.replace(/\r\n?/g, "\n"));
    const lines = text.split("\n");
    held = (lines.pop() ?? "").slice(-MAX_HELD);
    let moved = false;
    for (const l of lines) if (line(l)) moved = true;
    return moved ? snapshot() : null;
  };
}
