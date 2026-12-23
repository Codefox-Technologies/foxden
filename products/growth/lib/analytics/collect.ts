import { rateLimitInfo } from "@codefox/shared/http/rate-limit.ts";
import type { DropReason, RegionId } from "@/lib/db/schema/revenue";
import { looksLikeToken, visitorKeys } from "@/lib/pages/visits";
import { cleanPath, keepable } from "@/lib/revenue/collect";

/**
 * Every part is cleaned before it is counted. A name is never one that looks like an address, a token or a long
 * number; a property's text that names someone becomes `:id`.
 */

export const ACTION_LIMITS = { name: 60, props: 5, key: 40, value: 100, amount: 1_000_000_000, ms: 30 * 60_000 } as const;
export type ActionKind = "custom" | "outbound" | "download" | "form" | "not_found";
/** The names the module sends for the automatic events; a company's own call with one of them is counted with them. */
export const RESERVED: Readonly<Record<string, ActionKind>> = { "Outbound link": "outbound", "File download": "download", "Form sent": "form", "Not found": "not_found" };

export interface ActionEvent {
  type: "action";
  name: string;
  kind: ActionKind;
  path: string;
  props: Record<string, string>;
  propsDropped: number;
  valueMinor: number | null;
  currency: string;
  visitor: string | null;
  region: RegionId;
  growthPage: string | null;
}
export interface EngagementEvent {
  type: "engagement";
  path: string;
  ms: number;
  scroll: number;
  /** The page before it on the same site, or `''`. */
  from: string;
  visitor: string | null;
  region: RegionId;
  growthPage: string | null;
}
export type AnalyticsEvent = ActionEvent | EngagementEvent;

const VISITOR = /^[A-Za-z0-9]{22}$/;
const REGIONS: readonly RegionId[] = ["eu", "uk", "elsewhere", "unknown"];
const CURRENCIES = new Set(Intl.supportedValuesOf("currency"));
const names = (s: string) => /@|%40/i.test(s) || looksLikeToken(s) || /\d{6,}/.test(s);

export function cleanName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const name = keepable(raw).trim().replace(/\s+/g, " ").slice(0, ACTION_LIMITS.name);
  if (!name || names(name)) return null;
  return name;
}

export function cleanProps(raw: unknown): { props: Record<string, string>; dropped: number } {
  const props: Record<string, string> = {};
  let dropped = 0;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { props, dropped };
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const key = k.toLowerCase();
    if (!/^[a-z0-9_]{1,40}$/.test(key) || !["string", "number", "boolean"].includes(typeof v)) {
      dropped += 1;
      continue;
    }
    if (Object.keys(props).length >= ACTION_LIMITS.props) {
      dropped += 1;
      continue;
    }
    const text = keepable(String(v)).trim().slice(0, ACTION_LIMITS.value);
    props[key] = names(text) ? ":id" : text;
  }
  return { props, dropped };
}

/** Revenue's money rule: 1,000 JPY is 100000. */
export function cleanValue(raw: unknown): { minor: number; currency: string } | null {
  if (!Array.isArray(raw)) return null;
  const [amount, currency] = raw;
  if (typeof amount !== "number" || !Number.isFinite(amount) || amount < 0 || amount > ACTION_LIMITS.amount) return null;
  if (typeof currency !== "string" || !CURRENCIES.has(currency.toUpperCase())) return null;
  return { minor: Math.round(amount * 100), currency: currency.toUpperCase() };
}

/** Per address (IPv6 by its /64): these beacons never take a page view's place in revenue's limit. */
export const ANALYTICS_RATE = { max: 120, windowMs: 60_000 } as const;
export function analyticsMayCount(ip: string | null): boolean {
  const [first] = visitorKeys(ip);
  return rateLimitInfo("analytics.collect", first!.key, ANALYTICS_RATE).ok;
}

export function readAnalyticsEvent(o: Record<string, unknown>): { event: AnalyticsEvent } | { drop: DropReason } {
  const region = REGIONS.includes(o.z as RegionId) ? (o.z as RegionId) : "unknown";
  const visitor = typeof o.v === "string" && VISITOR.test(o.v) ? o.v : null;
  const growthPage = typeof o.g === "string" && /^pag_[A-Za-z0-9]{16}$/.test(o.g) ? o.g : null;
  const path = cleanPath(o.p);
  if (o.t === "g") {
    const ms = typeof o.ms === "number" && Number.isFinite(o.ms) && o.ms > 0 ? Math.min(Math.round(o.ms), ACTION_LIMITS.ms) : 0;
    if (!ms) return { drop: "shape" };
    const scroll = typeof o.sc === "number" && Number.isFinite(o.sc) ? Math.max(0, Math.min(10, Math.floor(o.sc))) : 0;
    return { event: { type: "engagement", path, ms, scroll, from: typeof o.fr === "string" && o.fr.startsWith("/") ? cleanPath(o.fr) : "", visitor, region, growthPage } };
  }
  const name = cleanName(o.n);
  if (!name) return { drop: "shape" };
  const { props, dropped } = cleanProps(o.o);
  const value = cleanValue(o.m);
  return { event: { type: "action", name, kind: RESERVED[name] ?? "custom", path, props, propsDropped: dropped, valueMinor: value?.minor ?? null, currency: value?.currency ?? "", visitor, region, growthPage } };
}
