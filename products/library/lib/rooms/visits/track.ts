/**
 * The counting rules are the old data room's: change one and a second read today is no longer a second
 * read last month. The browser and the server both import this, so it imports nothing but the pure slug
 * rule.
 */

import { slugify as sharedSlugify } from "@codefox/shared/format/slug.ts";

export const BEAT_MS = 15_000;
/** No beat may claim more than this. */
const MAX_BEAT_SECONDS = 20;
/** A beat may claim the wall time since the last one plus this much, for timer drift. */
const WALL_SLACK_SECONDS = 5;
/** The reader counts as active for this long after any input (the browser's rule). */
export const IDLE_MS = 45_000;
/** A reader back within this long continues the same visit. */
export const RESUME_MS = 30 * 60_000;
/** A visit with no beat for this long is over. */
export const IDLE_END_MS = 10 * 60_000;
/** After the leaving beacon, this long with nothing new and the visit is over. */
export const LEAVE_GRACE_MS = 2 * 60_000;
/** A section (or a PDF's page) counts as reached after this much reading. */
export const REACHED_SECONDS = 3;
/** The most a call's body may weigh. */
export const MAX_BODY_BYTES = 8 * 1024;
export const MAX_QUESTION = 2000;

/** The item key of a room's home when it has no home item (the old room's `_home`). */
export const HOME_KEY = "_home";

const VISIT_ID = /^(?:vis_[0-9A-Za-z]{16}|s_[A-Za-z0-9_-]{22})$/;

/** A visit id as Library mints it (`vis_`), or as the old room did (`s_`, kept by an import). */
export const isVisitId = (s: unknown): s is string => typeof s === "string" && VISIT_ID.test(s);

export interface Beat {
  seconds: number;
  /** Seconds per part (a doc's or an artifact's section, a PDF's page), never more in all than `seconds`. */
  parts: Record<string, number>;
  depth: number;
}

function finite(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

/**
 * At most MAX_BEAT_SECONDS, and never more than the wall time since this visit's previous beat (plus a
 * little slack). A part the item does not have is dropped.
 */
export function clampBeat(beat: { active?: unknown; sections?: unknown; depth?: unknown } | null | undefined, { elapsedMs, parts }: { elapsedMs: number; parts?: readonly string[] }): Beat {
  const claimed = finite(beat?.active);
  const wall = Math.max(0, elapsedMs / 1000 + WALL_SLACK_SECONDS);
  const seconds = Math.floor(Math.max(0, Math.min(claimed, MAX_BEAT_SECONDS, wall)));
  const allowed = new Set(parts ?? []);
  const raw: Array<[string, number]> = [];
  if (beat?.sections && typeof beat.sections === "object") {
    for (const [id, v] of Object.entries(beat.sections as Record<string, unknown>)) {
      if (allowed.has(id) && finite(v) > 0) raw.push([id, finite(v)]);
    }
  }
  const rawTotal = raw.reduce((s, [, v]) => s + v, 0);
  const scale = rawTotal > seconds ? seconds / rawTotal : 1;
  const out: Record<string, number> = {};
  let given = 0;
  for (const [id, v] of raw) {
    const n = Math.floor(v * scale);
    if (n > 0) {
      out[id] = n;
      given += n;
    }
  }
  // Rounding never loses the whole beat's attribution: the remainder goes to the biggest part.
  if (raw.length && given < Math.min(seconds, Math.floor(rawTotal))) {
    const top = raw.slice().sort((a, b) => b[1] - a[1])[0]![0];
    out[top] = (out[top] ?? 0) + Math.min(seconds, Math.floor(rawTotal)) - given;
  }
  const depth = Math.min(1, Math.max(0, finite(beat?.depth)));
  return { seconds, parts: out, depth };
}

/** A coarse browser family: never the full user-agent string. */
export function uaFamily(ua = ""): string {
  const os = /iPhone|iPad|iPod/.test(ua)
    ? "iOS"
    : /Android/.test(ua)
      ? "Android"
      : /Mac OS X|Macintosh/.test(ua)
        ? "macOS"
        : /Windows/.test(ua)
          ? "Windows"
          : /Linux|CrOS/.test(ua)
            ? "Linux"
            : "other";
  const browser = /Edg\//.test(ua)
    ? "Edge"
    : /OPR\//.test(ua)
      ? "Opera"
      : /Firefox\/|FxiOS/.test(ua)
        ? "Firefox"
        : /Chrome\/|CriOS/.test(ua)
          ? "Chrome"
          : /Safari\//.test(ua)
            ? "Safari"
            : "Browser";
  return `${browser} on ${os}`;
}

/** The old room's slug rule for a section's id. */
const slugify = (s: string) => sharedSlugify(s, { decompose: "strip-marks", stripMarkup: true });

/** A doc's top-level block, as far as sections are concerned: a heading's level and text, or anything else (0). */
export interface Block {
  level: number;
  text: string;
}

export interface DocSection {
  id: string;
  title: string;
  /** The index, among the doc's top-level blocks, of the heading that starts it; -1 for the introduction. */
  at: number;
}

/**
 * Split at first and second level headings, except one that opens the doc and repeats its title. The
 * server reads them from markdown (./parts.ts) and the browser from the drawn page: both must get the same
 * ids.
 */
export function docSections(blocks: readonly Block[]): DocSection[] {
  const parts: DocSection[] = [];
  const solid = (b: Block) => b.level > 0 || b.text.trim() !== "";
  const first = blocks.findIndex(solid);
  let cur: DocSection & { content: boolean; heading: boolean } = { id: "intro", title: "Introduction", at: -1, content: false, heading: false };
  const used = new Set<string>();
  blocks.forEach((b, i) => {
    // A leading first-level heading repeats the title the page already sets: it is left out altogether.
    if (i === first && b.level === 1) return;
    if (b.level > 0 && b.level <= 2) {
      if (cur.content) parts.push(cur);
      let id = slugify(b.text) || "section"; // (the old room would have kept an empty id; a part needs one)
      while (used.has(id) || id === "intro") id += "-2";
      used.add(id);
      cur = { id, title: b.text.replace(/[*_`]/g, ""), at: i, content: false, heading: true };
      return;
    }
    if (solid(b)) cur.content = true;
  });
  if (cur.content || cur.heading) parts.push(cur);
  return parts.map(({ id, title, at }) => ({ id, title, at }));
}
