import type { GmailMessage, RelationshipSignals } from "./types";
import { warmthScore, type WarmthWeights } from "./engagement";

/**
 * Pure mailbox → relationship signals. Direction is inferred from the
 * From address vs the connected mailbox's own addresses. Score is
 * recency-weighted: a fresh two-way thread beats an old pile of mail.
 */
export function computeSignals(
  messages: GmailMessage[],
  selfAddresses: Set<string>,
  now: Date,
  weights: WarmthWeights,
): RelationshipSignals {
  const cutoff = now.getTime() - 90 * 86_400_000;
  let inbound = 0;
  let outbound = 0;
  let lastIn: number | null = null;
  let lastOut: number | null = null;

  for (const msg of messages) {
    const at = Date.parse(msg.receivedAt);
    if (!Number.isFinite(at) || at < cutoff) continue;
    const fromSelf = msg.from.email ? selfAddresses.has(msg.from.email.toLowerCase()) : false;
    if (fromSelf) {
      outbound += 1;
      if (lastOut === null || at > lastOut) lastOut = at;
    } else {
      inbound += 1;
      if (lastIn === null || at > lastIn) lastIn = at;
    }
  }

  // The team's weights (`engagement_score`), as the firm-wide rollup scores.
  const score = warmthScore({ in: inbound, out: outbound, lastIn, lastOut }, now, weights);

  return {
    inbound90d: inbound,
    outbound90d: outbound,
    lastInboundAt: lastIn ? new Date(lastIn).toISOString() : null,
    lastOutboundAt: lastOut ? new Date(lastOut).toISOString() : null,
    score,
  };
}

interface CacheEntry<T> { value: T; expiresAt: number }
const cache = new Map<string, CacheEntry<unknown>>();

export async function withTtlCache<T>(
  key: string,
  ttlMs: number,
  compute: () => Promise<T>,
): Promise<T> {
  const hit = cache.get(key);
  if (hit && hit.expiresAt > Date.now()) return hit.value as T;
  const value = await compute();
  cache.set(key, { value, expiresAt: Date.now() + ttlMs });
  return value;
}

export function invalidateCachePrefix(prefix: string): void {
  for (const key of cache.keys()) if (key.startsWith(prefix)) cache.delete(key);
}
