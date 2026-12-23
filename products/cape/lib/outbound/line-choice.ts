import { countryOf, normaliseDialled } from "./number";

/**
 * The provider prices by where a call comes from, so one line for every destination is wrong on an install with lines
 * in more than one country.
 */

export type LineReason = "chosen" | "local" | "cheapest" | "fallback";

export interface LineChoice { id: string; clientId: string; e164: string }

/**
 * `lines` must be OLDEST FIRST. A line with no stored price takes no part: an unknown price is never taken for a
 * cheap one. Only the fallback line's client's lines are candidates, so a call is never presented or billed as
 * another client's. `priceOf` must never look a price up from the provider.
 */
export async function chooseLine<L extends LineChoice>(lines: L[], fallbackId: string | null, to: string | null,
  priceOf: (line: L, number: { e164: string; country: string }) => Promise<number | null>, home = "ZA"): Promise<(L & { reason: LineReason }) | undefined> {
  const fallback = lines.find(l => l.id === fallbackId) ?? lines[0];
  if (!fallback) return undefined;
  const dialled = to ? normaliseDialled(to, home) : null;
  if (!dialled?.ok || !dialled.country) return { ...fallback, reason: "fallback" };
  const number = { e164: dialled.e164, country: dialled.country };
  const own = lines.filter(l => l.clientId === fallback.clientId);
  const first = (among: L[]) => among.find(l => l.id === fallback.id) ?? among[0];
  const local = own.filter(l => countryOf(l.e164) === number.country);
  if (local.length) return { ...first(local), reason: "local" };
  if (own.length > 1) {
    const priced: { line: L; usd: number }[] = [];
    for (const line of own) {
      const usd = await priceOf(line, number);
      if (usd !== null) priced.push({ line, usd });
    }
    if (priced.length) {
      const lowest = Math.min(...priced.map(p => p.usd));
      return { ...first(priced.filter(p => p.usd === lowest).map(p => p.line)), reason: "cheapest" };
    }
  }
  return { ...fallback, reason: "fallback" };
}
