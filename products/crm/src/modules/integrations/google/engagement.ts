import type { GmailMessage } from "./types";

/**
 * Pure firm-wide engagement aggregation: bucket every message to the
 * counterparty domain, dedup across mailboxes by RFC Message-ID, and
 * keep only aggregate counts — never subjects or bodies.
 */

interface DomainEngagement {
  domain: string;
  messages90d: number;
  inbound90d: number;
  outbound90d: number;
  lastInboundAt: string | null;
  lastOutboundAt: string | null;
  score: number;
}

const FREEMAIL = new Set([
  "gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com",
  "yahoo.com", "icloud.com", "me.com", "proton.me", "protonmail.com", "aol.com",
]);

export function domainOf(email: string | null | undefined): string | null {
  const at = email?.lastIndexOf("@") ?? -1;
  if (at < 0) return null;
  const domain = email!.slice(at + 1).trim().toLowerCase();
  return domain || null;
}

/**
 * How a mailbox warmth score is made (INT-16, the configuration plan's Day 6):
 * up to `recency` points for the last message, halved every `halfLifeDays`
 * idle days; up to `volume` points, two per message in the window; and
 * `twoWay` points once mail has gone both ways. Capped at 100. The team's
 * `engagement_score` setting, changed on Reports' Engagement tab; the defaults
 * are what the code held. The firm-wide rollup and a person's mailbox panel
 * score by this one function.
 */
export interface WarmthWeights {
  recency: number;
  halfLifeDays: number;
  volume: number;
  twoWay: number;
}
export const WARMTH_WEIGHT_DEFAULTS: WarmthWeights = { recency: 60, halfLifeDays: 14, volume: 30, twoWay: 10 };

export function warmthScore(
  c: { in: number; out: number; lastIn: number | null; lastOut: number | null },
  now: Date,
  w: WarmthWeights,
): number {
  const lastTouch = Math.max(c.lastIn ?? 0, c.lastOut ?? 0);
  const daysSince = lastTouch ? (now.getTime() - lastTouch) / 86_400_000 : Infinity;
  const recency = Number.isFinite(daysSince) ? w.recency * Math.pow(0.5, daysSince / w.halfLifeDays) : 0;
  const volume = Math.min(w.volume, (c.in + c.out) * 2);
  const twoWay = c.in > 0 && c.out > 0 ? w.twoWay : 0;
  return Math.round(Math.min(100, recency + volume + twoWay));
}

export function aggregateEngagement(
  messagesByMailbox: Map<string, GmailMessage[]>,
  orgDomains: Set<string>,
  now: Date,
  weights: WarmthWeights,
): DomainEngagement[] {
  const seen = new Set<string>();
  const buckets = new Map<
    string,
    { in: number; out: number; lastIn: number | null; lastOut: number | null }
  >();
  const cutoff = now.getTime() - 90 * 86_400_000;

  for (const [mailbox, messages] of messagesByMailbox) {
    const self = mailbox.toLowerCase();
    for (const msg of messages) {
      const dedupKey = msg.messageIdHeader ?? `${msg.id}`;
      if (seen.has(dedupKey)) continue;
      seen.add(dedupKey);
      const at = Date.parse(msg.receivedAt);
      if (!Number.isFinite(at) || at < cutoff) continue;

      const fromSelfSide = domainOf(msg.from.email) ? orgDomains.has(domainOf(msg.from.email)!) : false;
      const counterparties = new Set<string>();
      const candidates = fromSelfSide ? [...msg.to, ...msg.cc] : [msg.from];
      for (const p of candidates) {
        const domain = domainOf(p.email);
        if (domain && !orgDomains.has(domain) && !FREEMAIL.has(domain)) counterparties.add(domain);
      }
      void self;
      for (const domain of counterparties) {
        const bucket = buckets.get(domain) ?? { in: 0, out: 0, lastIn: null, lastOut: null };
        if (fromSelfSide) {
          bucket.out += 1;
          if (bucket.lastOut === null || at > bucket.lastOut) bucket.lastOut = at;
        } else {
          bucket.in += 1;
          if (bucket.lastIn === null || at > bucket.lastIn) bucket.lastIn = at;
        }
        buckets.set(domain, bucket);
      }
    }
  }

  return [...buckets.entries()].map(([domain, b]) => ({
    domain,
    messages90d: b.in + b.out,
    inbound90d: b.in,
    outbound90d: b.out,
    lastInboundAt: b.lastIn ? new Date(b.lastIn).toISOString() : null,
    lastOutboundAt: b.lastOut ? new Date(b.lastOut).toISOString() : null,
    score: warmthScore(b, now, weights),
  }));
}
