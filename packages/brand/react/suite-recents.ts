import { useEffect, useState } from "react";
import { suiteCookieDomain } from "./suite-theme";
import { safeLocal } from "./storage";

/**
 * Which suite apps this person opens, kept so the switcher and the dock can put the ones they use first.
 *
 * The record is one short cookie on the suite's parent domain (the way the theme travels, `suite-theme.ts`), so
 * opening Arctic from Fennec counts for Admin too; where there is no parent domain (localhost, an IP) each origin
 * keeps its own copy in browser storage. It holds only an app id, a count and a day number: no URL, no name, no time
 * of day. Anything that does not parse is ignored, so the cookie can never carry more than that.
 *
 * Rank = how often, discounted by how long ago: every ten days without an open halves an app's weight, so
 * last month's favourite gives way to this week's. An app never opened keeps the registry's order, after the used.
 */
export const SUITE_RECENTS_COOKIE = "fx-recent";
const KEEP = 12;
const HALF_LIFE_DAYS = 10;
const YEAR = 60 * 60 * 24 * 365;
const ID = /^[a-z][a-z0-9-]{0,23}$/;

export type Recents = Record<string, { n: number; day: number }>;

const today = () => Math.floor(Date.now() / 86_400_000);

/** `id.count.day,id.count.day`, only well-formed entries. */
export function parseRecents(text: string | null | undefined): Recents {
  const out: Recents = {};
  for (const part of (text ?? "").split(",")) {
    const [id, n, day] = part.split(".");
    if (!id || !ID.test(id)) continue;
    const count = Number(n);
    const when = Number(day);
    if (Number.isInteger(count) && Number.isInteger(when) && count > 0 && count < 100_000 && when > 0) out[id] = { n: count, day: when };
  }
  return out;
}

export function stringifyRecents(recents: Recents): string {
  return Object.entries(recents)
    .sort((a, b) => b[1].day - a[1].day)
    .slice(0, KEEP)
    .map(([id, v]) => `${id}.${v.n}.${v.day}`)
    .join(",");
}

function cookieValue(): string | null {
  for (const part of document.cookie.split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === SUITE_RECENTS_COOKIE) return rest.join("=");
  }
  return null;
}

export function readRecents(): Recents {
  try {
    if (typeof document === "undefined") return {};
    return parseRecents(cookieValue() ?? safeLocal.get(SUITE_RECENTS_COOKIE));
  } catch {
    return {};
  }
}

/** An app was opened: one more, today. */
export function recordOpen(id: string): void {
  try {
    if (typeof document === "undefined" || !ID.test(id)) return;
    const recents = readRecents();
    recents[id] = { n: (recents[id]?.n ?? 0) + 1, day: today() };
    const text = stringifyRecents(recents);
    const domain = suiteCookieDomain(location.hostname);
    if (domain) {
      document.cookie = `${SUITE_RECENTS_COOKIE}=${text}; Domain=${domain}; Path=/; Max-Age=${YEAR}; SameSite=Lax${location.protocol === "https:" ? "; Secure" : ""}`;
    } else {
      safeLocal.set(SUITE_RECENTS_COOKIE, text);
    }
  } catch {
    // A browser that refuses both keeps the registry's order.
  }
}

/** Most used and most recent first; the rest keep their given order. Pure, so it can be tested. */
export function rankApps<T extends { id: string }>(items: readonly T[], recents: Recents, now = today()): T[] {
  const score = (id: string) => {
    const seen = recents[id];
    return seen ? seen.n * 0.5 ** (Math.max(0, now - seen.day) / HALF_LIFE_DAYS) : 0;
  };
  return items
    .map((item, index) => ({ item, index, score: score(item.id) }))
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((row) => row.item);
}

/** The ranking after mount (the server and first paint keep the given order, so hydration matches). */
export function useRankedApps<T extends { id: string }>(items: readonly T[]): T[] {
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);
  return ready ? rankApps(items, readRecents()) : [...items];
}
