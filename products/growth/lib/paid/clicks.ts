import { sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import type { ClickKind, WaitingClick } from "@/lib/db/schema";
import type { FormExtra, FormExtraHooks, FormQuestion } from "@/lib/forms/extras";
import { drawnQuestion } from "./question";

/**
 * Click ids are read from the request's own address and written into the sign-up form as hidden fields. Nothing is
 * stored on the visitor's device, and nothing is kept unless they sign up, and never for a browser sending Global
 * Privacy Control or a person who said no to ads. Meta's is kept as Meta asks for it, `fb.1.<ms>.<fbclid>`.
 */

export const CLICK_PARAMS = ["gclid", "gbraid", "wbraid", "fbclid", "li_fat_id", "msclkid"] as const;
export type ClickParam = (typeof CLICK_PARAMS)[number];

const KIND_OF: Readonly<Record<ClickParam, ClickKind>> = { gclid: "gclid", gbraid: "gbraid", wbraid: "wbraid", fbclid: "fbc", li_fat_id: "li_fat_id", msclkid: "msclkid" };

export const PLATFORM_OF_CLICK: Readonly<Record<ClickKind, "google" | "meta" | "linkedin" | "microsoft">> = { gclid: "google", gbraid: "google", wbraid: "google", fbc: "meta", li_fat_id: "linkedin", msclkid: "microsoft" };

const SHAPE = /^[A-Za-z0-9._-]{1,500}$/;
export const fieldOf = (p: ClickParam) => `ads_${p}`;
export const SEEN_FIELD = "ads_seen";
const DAY_MS = 86_400_000;
/** A click is kept 90 days, the longest any platform takes one. */
export const CLICK_KEEP_DAYS = 90;

export function clickIdsOf(params: URLSearchParams): Partial<Record<ClickParam, string>> {
  const out: Partial<Record<ClickParam, string>> = {};
  for (const p of CLICK_PARAMS) {
    const v = params.get(p);
    if (v && SHAPE.test(v)) out[p] = v;
  }
  return out;
}

export function clickFields(params: URLSearchParams, now: Date): FormExtra[] {
  const ids = Object.entries(clickIdsOf(params)) as Array<[ClickParam, string]>;
  if (!ids.length) return [];
  return [...ids.map(([p, v]) => ({ name: fieldOf(p), value: v })), { name: SEEN_FIELD, value: String(now.getTime()) }];
}

/**
 * Each is shape-checked again (a post can carry anything); the page's time is taken only within the last 90 days and
 * not ahead of now, else the sign-up's own.
 */
export function clicksPosted(values: FormData, now: Date): WaitingClick[] {
  const seenRaw = Number(values.get(SEEN_FIELD));
  const seen = Number.isInteger(seenRaw) && seenRaw <= now.getTime() + 5 * 60_000 && seenRaw > now.getTime() - CLICK_KEEP_DAYS * DAY_MS ? Math.min(seenRaw, now.getTime()) : now.getTime();
  const out: WaitingClick[] = [];
  for (const p of CLICK_PARAMS) {
    const v = values.get(fieldOf(p));
    if (typeof v !== "string" || !SHAPE.test(v)) continue;
    out.push({ kind: KIND_OF[p], value: p === "fbclid" ? `fb.1.${seen}.${v}` : v, seen_at: new Date(seen).toISOString() });
  }
  return out;
}

export const ADS_TICK = { name: "ads_consent", value: "yes", version: "ads_version" } as const;

export const paidFormExtras: FormExtraHooks = {
  extras: clickFields,
  async questions(dbx: DbOrTx, form: { asksAds: boolean }): Promise<FormQuestion[]> {
    if (!form.asksAds) return [];
    const q = await drawnQuestion(dbx);
    return [{ name: ADS_TICK.name, value: ADS_TICK.value, label: q.words, hidden: [{ name: ADS_TICK.version, value: String(q.version) }] }];
  },
};

/**
 * A script for the company's own page that copies the page address's click ids into the form frame's address. It
 * reads only the address, keeps nothing and sets no cookie.
 */
export function embedClickLine(embedUrl: string): string {
  const src = embedUrl.replace(/[\\'"<>]/g, "");
  return `<script>(function(){var f=document.querySelector('iframe[src^="${src}"]');if(!f)return;var q=new URLSearchParams(location.search),u=new URL(f.src);${JSON.stringify([...CLICK_PARAMS])}.forEach(function(k){var v=q.get(k);if(v)u.searchParams.set(k,v)});f.src=u.toString()})();</script>`;
}

export async function clicksSeen(dbx: DbOrTx, now: Date = new Date()): Promise<{ signups: number; byPlatform: Record<"google" | "meta" | "linkedin" | "microsoft", number> }> {
  const since = new Date(now.getTime() - 30 * DAY_MS).toISOString();
  const [total] = (await dbx.execute(sql`SELECT count(*)::int AS n FROM form_signups WHERE state = 'confirmed' AND confirmed_at >= ${since}::timestamptz`)) as unknown as Array<{ n: number }>;
  const rows = (await dbx.execute(sql`SELECT kind, count(DISTINCT coalesce(source_ref, id))::int AS n FROM ad_clicks WHERE seen_at >= ${since}::timestamptz GROUP BY kind`)) as unknown as Array<{ kind: ClickKind; n: number }>;
  const byPlatform = { google: 0, meta: 0, linkedin: 0, microsoft: 0 };
  for (const r of rows) byPlatform[PLATFORM_OF_CLICK[r.kind]] += r.n;
  return { signups: total?.n ?? 0, byPlatform };
}

/**
 * The placeholders are each platform's own: check them again when a platform changes them. `utm_campaign` names the
 * campaign by its id.
 */
export const TAG_PARAMETERS: ReadonlyArray<{ platform: "google" | "meta" | "linkedin" | "microsoft"; where: string; value: string }> = [
  { platform: "google", where: "Google Ads: the account's final URL suffix", value: "utm_source=google&utm_medium=cpc&utm_campaign={campaignid}" },
  { platform: "meta", where: "Meta: each ad's URL parameters", value: "utm_source=meta&utm_medium=paid&utm_campaign={{campaign.id}}" },
  { platform: "linkedin", where: "LinkedIn: each campaign's URL tracking parameters", value: "utm_source=linkedin&utm_medium=paid&utm_campaign={{CAMPAIGN_ID}}" },
  { platform: "microsoft", where: "Microsoft Advertising: the account's final URL suffix", value: "utm_source=bing&utm_medium=cpc&utm_campaign={CampaignId}" },
];
