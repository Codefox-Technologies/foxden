import { sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import type { AdAccountPlatform, ConversionEventKind, ReleasedConversion } from "@/lib/db/schema";
import { ADS_JOINS, adsReach, adsWhyNot, stricterReach, type Allowed, type AdsReach, type NotAllowed } from "./permission";
import { CONVERSIONS } from "./platforms/limits";
import type { ClickIdKind } from "./platforms/types";

/**
 * One function decides each event's send to each destination, so the collector, Send past events and the sender ask
 * the same question. An event goes only when all hold: the destination is still released, it happened after the start
 * (or past events were released), the person passes the rule for conversions on this platform (`adsAllowed`), the
 * platform can match them, and it is inside the platform's window. Google waits until its click is six hours old.
 */

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

export interface Click {
  kind: ClickIdKind;
  value: string;
  seenAt: Date;
}

export interface PlanInput {
  platform: AdAccountPlatform;
  kind: ConversionEventKind;
  happenedAt: Date;
  /** The person under the rule, for this platform; null once they were erased. */
  allowed: Allowed | null;
  clicks: readonly Click[];
  hasAddress: boolean;
  beforeStart: boolean;
  destinationOff: boolean;
  now: Date;
}

export interface Plan {
  state: "due" | "waiting" | "not_sent";
  reason: string | null;
  matchedBy: string[];
  sendAfter: Date | null;
  click: Click | null;
}

const notSent = (reason: string): Plan => ({ state: "not_sent", reason, matchedBy: [], sendAfter: null, click: null });

export function clickFor(platform: AdAccountPlatform, clicks: readonly Click[], happenedAt: Date): Click | null {
  const limits = CONVERSIONS[platform];
  for (const kind of limits.clicks) {
    const found = clicks
      .filter((c) => c.kind === kind && c.seenAt.getTime() <= happenedAt.getTime() && happenedAt.getTime() - c.seenAt.getTime() <= limits.maxEventAgeDays * DAY_MS)
      .sort((x, y) => y.seenAt.getTime() - x.seenAt.getTime())[0];
    if (found) return found;
  }
  return null;
}

export function planSend(p: PlanInput): Plan {
  const limits = CONVERSIONS[p.platform];
  if (p.destinationOff) return notSent("destination_off");
  if (p.kind !== "happened") return limits.corrections ? { state: "due", reason: null, matchedBy: [], sendAfter: null, click: null } : notSent("no_corrections");
  if (!p.allowed) return notSent("erased");
  if (!p.allowed.allowed) return notSent(p.allowed.why === "not_named" ? "not_named" : "no_permission");
  const click = clickFor(p.platform, p.clicks, p.happenedAt);
  const byAddress = p.hasAddress && (limits.byAddress || click !== null);
  if (!click && !limits.byAddress) return notSent("no_click");
  if (!click && !byAddress) return notSent("no_match");
  // How old it may be: Google's window runs from the click; the others' from the event.
  const age = p.now.getTime() - (limits.byAddress ? p.happenedAt.getTime() : click!.seenAt.getTime());
  if (age > limits.maxEventAgeDays * DAY_MS) return notSent("too_old");
  // Held back for having happened before the start only when it could go: what Send past events offers is sendable.
  if (p.beforeStart) return notSent("before_start");
  const matchedBy = [...(click ? [click.kind] : []), ...(byAddress ? ["address"] : [])];
  const sendAfter = click && limits.minClickAgeHours ? new Date(click.seenAt.getTime() + limits.minClickAgeHours * HOUR_MS) : null;
  if (sendAfter && sendAfter.getTime() > p.now.getTime()) return { state: "waiting", reason: null, matchedBy, sendAfter, click };
  return { state: "due", reason: null, matchedBy, sendAfter: null, click };
}

export interface ContactFacts {
  clicks: Map<string, Click[]>;
  hasAddress: Set<string>;
  allowed: (contactId: string, platform: AdAccountPlatform) => Allowed | null;
}

/**
 * The stricter of what was released and the workspace's rule now: a narrowing applies at once, a widening waits for a
 * person to release it.
 */
export async function conversionReach(dbx: DbOrTx, released: Pick<ReleasedConversion, "rule" | "namedOnly" | "leaveOutEea">): Promise<AdsReach> {
  return stricterReach({ rule: released.rule, namedOnly: released.namedOnly, leaveOutEea: released.leaveOutEea }, await adsReach(dbx, "conversions"));
}

export async function factsFor(dbx: DbOrTx, contactIds: readonly string[], platforms: readonly AdAccountPlatform[], reach: AdsReach): Promise<ContactFacts> {
  const ids = [...new Set(contactIds)];
  const clicks = new Map<string, Click[]>();
  const hasAddress = new Set<string>();
  const answers = new Map<AdAccountPlatform, Map<string, Allowed>>();
  if (ids.length) {
    // Growth's own click ids hold Meta's already as fbc; a tracked website visit's fbclid is made into fbc with the
    // visit's time.
    const rows = (await dbx.execute(sql`
      SELECT contact_id, kind, value, seen_at FROM ad_clicks WHERE contact_id IN ${ids}
      UNION ALL
      SELECT contact_id, CASE click_kind WHEN 'fbclid' THEN 'fbc' ELSE click_kind END,
        CASE click_kind WHEN 'fbclid' THEN 'fb.1.' || floor(extract(epoch FROM started_at) * 1000)::bigint || '.' || click_id ELSE click_id END, started_at
      FROM site_visits WHERE contact_id IN ${ids} AND click_id IS NOT NULL AND click_kind IN ('gclid', 'gbraid', 'wbraid', 'fbclid', 'li_fat_id', 'msclkid')`)) as unknown as Array<{ contact_id: string; kind: ClickIdKind; value: string; seen_at: string | Date }>;
    for (const r of rows) clicks.set(r.contact_id, [...(clicks.get(r.contact_id) ?? []), { kind: r.kind, value: r.value, seenAt: new Date(r.seen_at) }]);
    const addressed = (await dbx.execute(sql`SELECT id FROM contacts WHERE id IN ${ids} AND btrim(email) <> ''`)) as unknown as Array<{ id: string }>;
    for (const r of addressed) hasAddress.add(r.id);
    for (const p of new Set(platforms)) {
      const rows = (await dbx.execute(sql`SELECT c.id, ${adsWhyNot(reach, p)} AS why FROM contacts c ${ADS_JOINS} WHERE c.id IN ${ids}`)) as unknown as Array<{ id: string; why: NotAllowed | null }>;
      answers.set(p, new Map(rows.map((r) => [r.id, r.why === null ? { allowed: true } : { allowed: false, why: r.why }])));
    }
  }
  return { clicks, hasAddress, allowed: (contactId, platform) => answers.get(platform)?.get(contactId) ?? null };
}
