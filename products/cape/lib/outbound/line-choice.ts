import { countryOf, normaliseDialled } from "./number";

/**
 * Line by destination: which of a tenant's lines a dial goes out on when no line is named for it.
 *
 * Production had a US line and a South African one, and Settings → Calling's one "default line" set to the SA line so SA
 * calls cost about USD 0.05 a minute rather than 0.37–0.47. Every other dial took it too: a UK mobile went out from South
 * Africa at USD 0.473 a minute, where the US line pays 0.0305. The provider prices by where a call comes from, and a
 * callee answers a local number more readily than a foreign one, so one line for every destination is wrong on any
 * install with lines in more than one country.
 *
 * Pure: the engine reads the lines and the stored prices (`lib/engine/outbound.ts` `dialLine`); this is only the order.
 */

/**
 * Why a dial goes out on its line: `chosen` — a line named for the call (the agent's, a lead's, list's or campaign's caller
 * ID, the line a call back's caller rang); `local` — a line in the callee's own country; `cheapest` — the lowest stored
 * price to the number; `fallback` — Settings → Calling's fallback line, else the oldest.
 */
export type LineReason = "chosen" | "local" | "cheapest" | "fallback";

/** What the choice reads of a line. */
export interface LineChoice { id: string; clientId: string; e164: string }

/**
 * The line a dial with no line named goes out on, from `lines` (the tenant's on this driver, OLDEST FIRST), in this order:
 *  1. a line in the callee's own country;
 *  2. else the line whose stored price to the number is lowest (`priceOf`; null: no stored price). A line with no price
 *     takes no part — an unknown price is never taken for a cheap one;
 *  3. else the fallback line (`fallbackId`, Settings → Calling's), else the oldest — the whole rule before this one.
 * Several lines in the country, or at the lowest price: the fallback line if it is one of them, else the oldest.
 *
 * The candidates are the lines of the fallback line's client — the client a dial with no line named has always been made
 * for — so choosing by destination never presents, budgets or bills a call as another client's. A `to` that isn't a
 * number takes the fallback. `priceOf` is asked only when no line is in the callee's country, and must never look a price
 * up from the provider (a dial reads only what is stored).
 */
export async function chooseLine<L extends LineChoice>(lines: L[], fallbackId: string | null, to: string | null,
  priceOf: (line: L, number: { e164: string; country: string }) => Promise<number | null>, home = "ZA"): Promise<(L & { reason: LineReason }) | undefined> {
  const fallback = lines.find(l => l.id === fallbackId) ?? lines[0];
  if (!fallback) return undefined;
  // 0100: `home`, the tenant's home country, where a number typed without its country code is read.
  const dialled = to ? normaliseDialled(to, home) : null;
  if (!dialled?.ok || !dialled.country) return { ...fallback, reason: "fallback" };
  const number = { e164: dialled.e164, country: dialled.country };
  const own = lines.filter(l => l.clientId === fallback.clientId);
  // Among several: the fallback line if it is one of them, else the oldest (`lines` is oldest first).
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
