/**
 * A robots.txt reader after RFC 9309: the longest match wins and an allow wins a tie. The watcher obeys the group
 * that names it, otherwise the `*` group; a file with neither allows. The whole file is scanned (a site may list
 * eighty crawlers before its `*`), and one too large to read whole allows nothing. The watcher's own pace is never
 * faster than `crawl-delay`.
 */

/** The most of a robots.txt read: RFC 9309 asks a crawler to read at least 500 kibibytes. Past it, nothing is allowed. */
export const ROBOTS_MAX_BYTES = 512_000;
/** The most characters a rule may hold besides its stars: no watched address is longer (`./fetch.ts`'s 2,000). */
const MAX_RULE_CHARS = 2_000;

interface Rule {
  allow: boolean;
  path: string;
}

interface Group {
  agents: string[];
  rules: Rule[];
  delay: number | null;
}

export interface Robots {
  /** The groups that name `*` or the watcher; no other group is kept. */
  groups: Group[];
  /** Then it allows nothing. */
  tooLarge?: boolean;
}

export interface RobotsVerdict {
  allowed: boolean;
  /** In seconds, or null. */
  delay: number | null;
  tooLarge?: true;
}

/** The rest are read past and dropped. */
export function parseRobots(text: string, tokens: readonly string[]): Robots {
  const groups: Group[] = [];
  let current: Group | null = null;
  let takingAgents = false;
  const close = () => {
    if (current && current.agents.some((a) => a === "*" || tokens.includes(a))) groups.push(current);
  };
  for (const raw of text.replace(/^﻿/, "").split(/\r\n|\r|\n/)) {
    const line = raw.replace(/#.*$/, "").trim();
    const colon = line.indexOf(":");
    if (colon < 1) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (key === "user-agent") {
      if (!takingAgents || !current) {
        close();
        current = { agents: [], rules: [], delay: null };
        takingAgents = true;
      }
      if (value) current.agents.push(value.toLowerCase());
      continue;
    }
    if (!current) continue;
    if (takingAgents && !current.agents.some((a) => a === "*" || tokens.includes(a))) {
      // Another crawler's group: its rules are skipped, not kept.
      current = { agents: [], rules: [], delay: null };
    }
    takingAgents = false;
    if (key === "allow" || key === "disallow") {
      // An empty disallow is no rule at all (everything allowed); an empty allow likewise. A run of stars is one star;
      // a rule with more characters besides its stars than the longest watched address could never match one.
      const path = value.replace(/\*+/g, "*");
      if (path && path.replace(/\*/g, "").length <= MAX_RULE_CHARS) current.rules.push({ allow: key === "allow", path });
    } else if (key === "crawl-delay") {
      const n = Number(value);
      if (Number.isFinite(n) && n >= 0) current.delay = Math.min(n, 86_400);
    }
  }
  close();
  return { groups };
}

/**
 * A rule's path as a pattern (`*` any run of characters, a trailing `$` the path's end): its length when it matches,
 * else -1. No RegExp: the parts between stars are found left to right, so a site's file can never make it backtrack.
 */
function matchLength(rule: string, path: string): number {
  const anchored = rule.endsWith("$");
  const body = anchored ? rule.slice(0, -1) : rule;
  const parts = body.split("*");
  const first = parts[0]!;
  if (!path.startsWith(first)) return -1;
  if (parts.length === 1) return !anchored || path.length === first.length ? body.length : -1;
  let at = first.length;
  for (const part of parts.slice(1, -1)) {
    const found = path.indexOf(part, at);
    if (found < 0) return -1;
    at = found + part.length;
  }
  const last = parts[parts.length - 1]!;
  const fits = anchored ? path.length - last.length >= at && path.endsWith(last) : path.indexOf(last, at) >= 0;
  return fits ? body.length : -1;
}

export const robotsTokens = (appName: string): string[] => ["pagewatch", appName.replace(/\s+/g, "").toLowerCase()];

export function robotsVerdict(robots: Robots, tokens: readonly string[], path: string): RobotsVerdict {
  if (robots.tooLarge) return { allowed: false, delay: null, tooLarge: true };
  const own = robots.groups.filter((g) => g.agents.some((a) => tokens.includes(a)));
  const chosen = own.length ? own : robots.groups.filter((g) => g.agents.includes("*"));
  if (!chosen.length) return { allowed: true, delay: null };
  let best: { length: number; allow: boolean } | null = null;
  for (const rule of chosen.flatMap((g) => g.rules)) {
    const length = matchLength(rule.path, path);
    if (length < 0) continue;
    if (!best || length > best.length || (length === best.length && rule.allow && !best.allow)) best = { length, allow: rule.allow };
  }
  const delays = chosen.map((g) => g.delay).filter((d): d is number => d !== null);
  return { allowed: best ? best.allow : true, delay: delays.length ? Math.max(...delays) : null };
}

export function robotsPath(url: string): string {
  const u = new URL(url);
  return `${u.pathname || "/"}${u.search}`;
}
