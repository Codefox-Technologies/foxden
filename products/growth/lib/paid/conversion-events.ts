import { decodeCursor, encodeCursor } from "@codefox/shared/list/cursor.ts";
import { clampLimit } from "@codefox/shared/list/params.ts";
import { sql } from "drizzle-orm";
import type { User } from "@/lib/auth/session";
import type { DbOrTx } from "@/lib/db/client";
import type { AdAccountPlatform, ConversionEventKind, ConversionSendState } from "@/lib/db/schema";
import { mayReadRevenue } from "@/lib/revenue/revenue";
import type { ConversionView } from "./conversions";
import { CONVERSIONS, LIMITS } from "./platforms/limits";
import { notSentWords } from "./words";

/** Counts and words, never a click id or a hash. */

/** Older page links used the same ISO instant and event id separated by a pipe. */
function eventPosition(raw?: string | null) {
  if (!raw) return null;
  const [k, id] = raw.split("|");
  const p = id ? { k, id } : decodeCursor(raw);
  if (!p || p === "invalid" || !p.k || !p.id || p.id.includes("\0")) return null;
  const at = new Date(p.k);
  return Number.isFinite(at.getTime()) && at.getUTCFullYear() > 0 && at.toISOString() === p.k ? p : null;
}

export interface SendLine {
  accountId: string;
  platform: AdAccountPlatform;
  account: string;
  state: ConversionSendState;
  reason: string | null;
  matchedBy: string[];
  sentAt: Date | null;
  sendAfter: Date | null;
  words: string;
}

export interface EventLine {
  id: string;
  kind: ConversionEventKind;
  occurrence: number;
  happenedAt: Date;
  contact: { id: string; name: string } | null;
  title: string | null;
  value: string | null;
  sends: SendLine[];
}

const KIND_WORDS: Readonly<Record<ConversionEventKind, string>> = { happened: "Happened", taken_back: "Taken back in Customers", value_changed: "Value changed" };
export const eventKindWords = (k: ConversionEventKind) => KIND_WORDS[k];

const CLICK_WORDS = new Set(["gclid", "gbraid", "wbraid", "fbc", "li_fat_id", "msclkid"]);

export function sendWords(s: { platform: AdAccountPlatform; state: ConversionSendState; reason: string | null; matchedBy: string[]; attempts: number; detail: string | null }, kind: ConversionEventKind): string {
  const label = LIMITS[s.platform].label;
  const company = LIMITS[s.platform].company;
  if (s.state === "sent") {
    if (kind === "taken_back") return `Taken back at ${label}.`;
    if (kind === "value_changed") return `Corrected at ${label}.`;
    const click = s.matchedBy.some((m) => CLICK_WORDS.has(m));
    const address = s.matchedBy.includes("address");
    return click && address ? "Sent, by its click id and address." : click ? "Sent, by its click id." : "Sent, by address.";
  }
  if (s.state === "waiting" && s.attempts > 0) return `Failed, trying again soon${s.detail ? `: ${s.detail}` : "."}`;
  if (s.state === "waiting") return `Waits: ${company} takes a click ${CONVERSIONS[s.platform].minClickAgeHours} hours after it happened.`;
  if (s.state === "due") return "Due: it goes at the next send.";
  if (s.state === "checking") return `With Zernio, which is still trying ${label}: read back soon, never sent twice${s.detail ? ` (${s.detail})` : "."}`;
  if (s.state === "refused") return `Refused by ${label}${s.detail ? `: ${s.detail}` : "."}`;
  if (s.state === "failed") return `Failed${s.detail ? `: ${s.detail}` : ""}. Send again from here.`;
  return notSentWords(s.reason ?? "", label, company, CONVERSIONS[s.platform].maxEventAgeDays, s.detail);
}

const money = (minor: number | null, currency: string | null) => (minor === null || !currency ? null : `${(minor / 100).toLocaleString("en-GB", { minimumFractionDigits: minor % 100 ? 2 : 0, maximumFractionDigits: 2 })} ${currency}`);

export async function listConversionEvents(dbx: DbOrTx, conversion: Pick<ConversionView, "id" | "source">, viewer: User, opts: { cursor?: string | null; limit?: number; accountId?: string | null; state?: ConversionSendState | null } = {}): Promise<{ events: EventLine[]; next: string | null }> {
  const conversionId = conversion.id;
  // Deal titles and values follow Revenue's rule, including corrections to earlier wins.
  const showDetails = conversion.source !== "deal_won" || (await mayReadRevenue(dbx, viewer));
  const limit = clampLimit(opts.limit, { fallback: 50, max: 200 });
  const pos = eventPosition(opts.cursor);
  const after = pos ? sql`AND (e.happened_at, e.id) < (${pos.k}::timestamptz, ${pos.id})` : sql``;
  const filter =
    opts.accountId || opts.state
      ? sql`AND EXISTS (SELECT 1 FROM ad_conversion_sends f WHERE f.event_id = e.id ${opts.accountId ? sql`AND f.account_id = ${opts.accountId}` : sql``} ${opts.state ? sql`AND f.state = ${opts.state}` : sql``})`
      : sql``;
  const rows = (await dbx.execute(sql`
    SELECT e.id, e.kind, e.occurrence, e.happened_at, e.title, e.value_minor, e.currency, c.id AS contact_id,
      nullif(btrim(coalesce(c.first_name, '') || ' ' || coalesce(c.last_name, '')), '') AS name, c.email
    FROM ad_conversion_events e LEFT JOIN contacts c ON c.id = e.contact_id
    WHERE e.conversion_id = ${conversionId} ${after} ${filter}
    ORDER BY e.happened_at DESC, e.id DESC LIMIT ${limit + 1}`)) as unknown as Array<{ id: string; kind: ConversionEventKind; occurrence: number; happened_at: string | Date; title: string | null; value_minor: number | null; currency: string | null; contact_id: string | null; name: string | null; email: string | null }>;
  const page = rows.slice(0, limit);
  const ids = page.map((r) => r.id);
  const sends = ids.length
    ? ((await dbx.execute(sql`
        SELECT s.event_id, s.account_id, a.platform, a.name AS account, s.state, s.reason, s.matched_by, s.sent_at, s.send_after, s.attempts, s.platform_detail
        FROM ad_conversion_sends s JOIN ad_accounts a ON a.id = s.account_id WHERE s.event_id IN ${ids} ORDER BY a.name`)) as unknown as Array<{ event_id: string; account_id: string; platform: AdAccountPlatform; account: string; state: ConversionSendState; reason: string | null; matched_by: string[]; sent_at: string | Date | null; send_after: string | Date | null; attempts: number; platform_detail: string | null }>)
    : [];
  const events = page.map((r): EventLine => ({
    id: r.id,
    kind: r.kind,
    occurrence: r.occurrence,
    happenedAt: new Date(r.happened_at),
    contact: r.contact_id ? { id: r.contact_id, name: r.name ?? r.email ?? "A contact" } : null,
    title: showDetails ? r.title : null,
    value: showDetails ? money(r.value_minor, r.currency) : null,
    sends: sends
      .filter((s) => s.event_id === r.id)
      .map((s) => ({
        accountId: s.account_id,
        platform: s.platform,
        account: s.account,
        state: s.state,
        reason: s.reason,
        matchedBy: s.matched_by,
        sentAt: s.sent_at ? new Date(s.sent_at) : null,
        sendAfter: s.send_after ? new Date(s.send_after) : null,
        words: sendWords({ platform: s.platform, state: s.state, reason: s.reason, matchedBy: s.matched_by, attempts: s.attempts, detail: s.platform_detail }, r.kind),
      })),
  }));
  const last = page.at(-1);
  return { events, next: rows.length > limit && last ? encodeCursor({ k: new Date(last.happened_at), id: last.id }) : null };
}

export interface ConversionFunnel {
  happened: number;
  fromAd: number;
  allowed: number;
  sent: number;
  byClick: number;
  byAddress: number;
  notFromAd: number;
  notAllowed: number;
}

export async function conversionFunnel(dbx: DbOrTx, conversionId: string, since: Date): Promise<ConversionFunnel> {
  const [r] = (await dbx.execute(sql`
    WITH ev AS (
      SELECT e.id,
        bool_or(s.matched_by && ARRAY['gclid','gbraid','wbraid','fbc','li_fat_id','msclkid']::text[]) AS from_ad,
        bool_or(coalesce(s.reason, '') NOT IN ('no_permission', 'not_named', 'erased')) AS allowed,
        bool_or(s.state = 'sent') AS sent,
        bool_or(s.state = 'sent' AND s.matched_by && ARRAY['gclid','gbraid','wbraid','fbc','li_fat_id','msclkid']::text[]) AS by_click
      FROM ad_conversion_events e LEFT JOIN ad_conversion_sends s ON s.event_id = e.id
      WHERE e.conversion_id = ${conversionId} AND e.kind = 'happened' AND e.happened_at >= ${since.toISOString()}::timestamptz
      GROUP BY e.id)
    SELECT count(*)::int AS happened, count(*) FILTER (WHERE from_ad)::int AS from_ad, count(*) FILTER (WHERE allowed)::int AS allowed,
      count(*) FILTER (WHERE sent)::int AS sent, count(*) FILTER (WHERE by_click)::int AS by_click,
      count(*) FILTER (WHERE sent AND NOT coalesce(by_click, false))::int AS by_address,
      count(*) FILTER (WHERE NOT coalesce(from_ad, false))::int AS not_from_ad, count(*) FILTER (WHERE NOT coalesce(allowed, false))::int AS not_allowed
    FROM ev`)) as unknown as Array<{ happened: number; from_ad: number; allowed: number; sent: number; by_click: number; by_address: number; not_from_ad: number; not_allowed: number }>;
  return { happened: r?.happened ?? 0, fromAd: r?.from_ad ?? 0, allowed: r?.allowed ?? 0, sent: r?.sent ?? 0, byClick: r?.by_click ?? 0, byAddress: r?.by_address ?? 0, notFromAd: r?.not_from_ad ?? 0, notAllowed: r?.not_allowed ?? 0 };
}
