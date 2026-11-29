/**
 * What makes `foxden logs` searchable, as pure functions: reading a compose
 * log line (which service said it, how loud it is), matching it against what
 * the operator asked for, and a streaming filter with grep's context lines so
 * a tail being followed is searched exactly like a window read once.
 *
 * Nothing here runs a command or draws; `commands/logs.ts` feeds it lines and
 * prints what comes back. Everything it reads is the box's own output, so the
 * caller strips escapes before a line reaches it.
 */

/** How loud a line is, quietest first. `fatal` sorts above `error`. */
export const LEVELS = ["debug", "info", "warn", "error", "fatal"] as const;
export type Level = (typeof LEVELS)[number];

/** The words `--level` takes. `fatal` is not one: `--level error` already includes it. */
export const LEVEL_WORDS = ["debug", "info", "warn", "error"] as const;

export interface LogLine {
  /** The compose service, with the replica suffix dropped (`app-1` is `app`); null when the line has no prefix. */
  service: string | null;
  /** The message, after the `service |` prefix. */
  text: string;
  /** The line exactly as docker printed it. */
  raw: string;
  level: Level;
}

/** `app-1  | message`, compose v2's prefix; `app_1 | ` was v1's. */
const PREFIX = /^([A-Za-z0-9][A-Za-z0-9_.-]*?)(?:[-_]\d+)?\s+\| ?(.*)$/;

/** One line of `docker compose logs` output. */
export function parseLine(raw: string): LogLine {
  const m = PREFIX.exec(raw);
  const service = m ? m[1]! : null;
  const text = m ? m[2]! : raw;
  return { service, text, raw, level: levelOf(text) };
}

const WORD_LEVEL: ReadonlyArray<[RegExp, Level]> = [
  [/\b(fatal|panic|critical|crit|emerg|emergency|alert)\b/i, "fatal"],
  [/\b(error|err|exception|traceback|unhandled|uncaught|failed)\b/i, "error"],
  [/\b(warn|warning)\b/i, "warn"],
  [/\b(debug|trace|verbose)\b/i, "debug"],
];

/** A level name as products write it, or null for one this does not know. */
function namedLevel(word: string): Level | null {
  const w = word.toLowerCase();
  if (["fatal", "panic", "critical", "crit", "emerg", "emergency", "alert"].includes(w)) return "fatal";
  if (["error", "err", "eror"].includes(w)) return "error";
  if (["warn", "warning"].includes(w)) return "warn";
  if (["info", "information", "notice", "log"].includes(w)) return "info";
  if (["debug", "trace", "verbose"].includes(w)) return "debug";
  return null;
}

/** pino's numbers: 10 trace, 20 debug, 30 info, 40 warn, 50 error, 60 fatal. */
function numericLevel(n: number): Level {
  if (n >= 60) return "fatal";
  if (n >= 50) return "error";
  if (n >= 40) return "warn";
  if (n >= 30) return "info";
  return "debug";
}

/**
 * How loud a message is. A structured line says so itself (a JSON `level`,
 * `severity` or `levelname`, a logfmt `level=`); anything else is judged by
 * its words, and a line with none of them is `info`.
 */
export function levelOf(text: string): Level {
  const trimmed = text.trimStart();
  if (trimmed.startsWith("{")) {
    try {
      const doc = JSON.parse(trimmed) as Record<string, unknown>;
      for (const key of ["level", "lvl", "severity", "levelname", "log.level"]) {
        const value = doc[key];
        if (typeof value === "number") return numericLevel(value);
        if (typeof value === "string") {
          const named = namedLevel(value);
          if (named !== null) return named;
        }
      }
    } catch {
      // Not JSON after all: judged by its words below.
    }
  }
  const logfmt = /\b(?:level|lvl|severity)=["']?(\w+)/i.exec(text);
  if (logfmt) {
    const named = namedLevel(logfmt[1]!);
    if (named !== null) return named;
  }
  for (const [pattern, level] of WORD_LEVEL) if (pattern.test(text)) return level;
  return "info";
}

/** Is `level` at least as loud as `floor`? */
export function atLeast(level: Level, floor: Level): boolean {
  return LEVELS.indexOf(level) >= LEVELS.indexOf(floor);
}

export interface SearchSpec {
  /** Any of these, case-insensitive. A term written `/…/` (flags allowed after) is a regular expression. */
  grep: readonly string[];
  /** None of these, same rules: the noise to drop (a health check's line every few seconds). */
  exclude: readonly string[];
  /** The quietest level kept. */
  level?: Level;
}

/** A spec that asks for nothing passes every line, so output is docker's own. */
export function isFiltering(spec: SearchSpec): boolean {
  return spec.grep.length > 0 || spec.exclude.length > 0 || spec.level !== undefined;
}

/** One term as a global, case-insensitive pattern; `/re/flags` as written (plus `g`). */
export function termPattern(term: string): RegExp {
  const literal = /^\/(.+)\/([a-z]*)$/.exec(term);
  if (literal) {
    const flags = new Set([...literal[2]!, "g"]);
    return new RegExp(literal[1]!, [...flags].join(""));
  }
  return new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
}

/** The first term that is not a usable pattern, with why, or null. Checked before the box is asked anything. */
export function badTerm(spec: SearchSpec): { term: string; why: string } | null {
  for (const term of [...spec.grep, ...spec.exclude]) {
    if (term === "") return { term, why: "an empty search matches every line" };
    try {
      termPattern(term);
    } catch (err) {
      return { term, why: err instanceof Error ? err.message : String(err) };
    }
  }
  return null;
}

export interface Matcher {
  test(line: LogLine): boolean;
  /** The [start, end) spans in `text` that a grep term matched, for highlighting. */
  spans(text: string): Array<[number, number]>;
}

export function matcher(spec: SearchSpec): Matcher {
  const grep = spec.grep.map(termPattern);
  const exclude = spec.exclude.map(termPattern);
  const hits = (patterns: RegExp[], text: string) =>
    patterns.some((p) => {
      p.lastIndex = 0;
      return p.test(text);
    });
  return {
    test(line) {
      if (spec.level !== undefined && !atLeast(line.level, spec.level)) return false;
      if (exclude.length > 0 && hits(exclude, line.raw)) return false;
      return grep.length === 0 || hits(grep, line.raw);
    },
    spans(text) {
      const out: Array<[number, number]> = [];
      for (const p of grep) {
        p.lastIndex = 0;
        for (let m = p.exec(text); m !== null; m = p.exec(text)) {
          if (m[0] === "") {
            p.lastIndex++;
            continue;
          }
          out.push([m.index, m.index + m[0].length]);
        }
      }
      // Sorted and merged, so overlapping terms highlight once.
      out.sort((a, b) => a[0] - b[0]);
      const merged: Array<[number, number]> = [];
      for (const s of out) {
        const last = merged.at(-1);
        if (last && s[0] <= last[1]) last[1] = Math.max(last[1], s[1]);
        else merged.push([...s]);
      }
      return merged;
    },
  };
}

/** One line the filter lets through: a match, a context line around one, or the `--` between two groups. */
export type Emitted = { kind: "match" | "context"; line: LogLine } | { kind: "gap" };

export interface LineFilter {
  push(raw: string): Emitted[];
  /** Lines read, and lines matched, so far. */
  readonly scanned: number;
  readonly matched: number;
  /** Matched lines per service (`null` service as `""`). */
  readonly byService: ReadonlyMap<string, number>;
}

/**
 * grep's `-C`: each match with up to `context` lines either side, a `gap`
 * between groups that do not touch. Streaming, so `--follow` searches as it
 * reads; a line is held only while it might still become context.
 */
export function lineFilter(spec: SearchSpec, context = 0): LineFilter {
  const m = matcher(spec);
  const before: LogLine[] = [];
  let after = 0;
  let printedAny = false;
  // Lines read since the last one printed, held or dropped: more than are held means a gap.
  let unprinted = 0;
  let scanned = 0;
  let matched = 0;
  const byService = new Map<string, number>();
  return {
    get scanned() {
      return scanned;
    },
    get matched() {
      return matched;
    },
    byService,
    push(raw) {
      scanned++;
      const line = parseLine(raw);
      const out: Emitted[] = [];
      if (m.test(line)) {
        matched++;
        byService.set(line.service ?? "", (byService.get(line.service ?? "") ?? 0) + 1);
        if (printedAny && context > 0 && unprinted > before.length) out.push({ kind: "gap" });
        for (const b of before) out.push({ kind: "context", line: b });
        before.length = 0;
        out.push({ kind: "match", line });
        printedAny = true;
        unprinted = 0;
        after = context;
        return out;
      }
      if (after > 0) {
        after--;
        out.push({ kind: "context", line });
        unprinted = 0;
        return out;
      }
      unprinted++;
      if (context > 0) {
        before.push(line);
        if (before.length > context) before.shift();
      }
      return out;
    },
  };
}
