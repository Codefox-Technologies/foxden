import { NETWORKS } from "@/lib/social/networks";
import type { NetworkId } from "@/lib/social/networks/types";

/** Never colour alone. Client-safe. */

export interface TouchLike {
  kind: "visit" | "email_click" | "signup" | "referral" | "booking" | (string & {});
  source: string;
  medium: string;
  campaign: string;
  referrerHost: string;
  clickKind: string;
  channel?: string | null;
  detail?: Record<string, unknown>;
  objectName?: string | null;
}

const NETWORK_OF: Array<[RegExp, NetworkId]> = [
  [/linkedin|lnkd\.in/, "linkedin"],
  [/bsky|bluesky/, "bluesky"],
  [/mastodon/, "mastodon"],
  [/facebook|(^|\.)fb(\.|$)|fbclid/, "facebook"],
  [/instagram|(^|\.)ig$/, "instagram"],
];

export function networkOfTouch(t: Pick<TouchLike, "source" | "referrerHost" | "clickKind">): NetworkId | null {
  const text = `${t.source} ${t.referrerHost} ${t.clickKind === "fbclid" ? "facebook" : ""}`.toLowerCase();
  for (const [re, id] of NETWORK_OF) if (re.test(text)) return id;
  return null;
}

export type TouchIcon = "mail" | "search" | "link" | "globe" | "megaphone" | "clipboard-list" | "user-plus";

export function iconOfTouch(t: TouchLike): TouchIcon {
  if (t.kind === "email_click" || /email|newsletter/.test(t.medium)) return "mail";
  if (t.kind === "signup") return "clipboard-list";
  if (t.kind === "referral") return "user-plus";
  if (t.clickKind && t.clickKind !== "fbclid") return "megaphone";
  if (/^(cpc|ppc|paid)/.test(t.medium)) return "megaphone";
  if (/google\.|bing\.|duckduckgo|yahoo\.|ecosia|search\.brave|baidu|yandex/.test(t.referrerHost) || t.medium === "organic") return "search";
  if (t.referrerHost || t.source) return "link";
  return "globe";
}

const sourceWords = (t: TouchLike): string => {
  const net = networkOfTouch(t);
  if (net) return NETWORKS[net].label;
  if (t.referrerHost) return t.referrerHost.replace(/^www\./, "");
  if (t.source) return t.source;
  return "";
};

export function touchWords(t: TouchLike): string {
  const name = t.objectName ?? null;
  if (t.kind === "email_click") return `Clicked in ${name ?? "an email"}`;
  if (t.kind === "booking") return `Booked a meeting from ${name ?? "an email"}`;
  if (t.kind === "signup") return `Signed up on ${(t.detail?.page as string | undefined) ? (name ?? "a page") : (name ?? (t.detail?.form as string | undefined) ?? "a form")}`;
  if (t.kind === "referral") return `Signed up through a referral${name ? `, ${name}` : ""}`;
  const from = sourceWords(t);
  const pages = typeof t.detail?.pages === "number" && t.detail.pages > 1 ? `: ${t.detail.pages} pages` : "";
  const campaign = t.campaign ? `, ${t.campaign.replace(/-/g, " ")}` : "";
  return `${from ? `Visited from ${from}` : "Visited directly"}${campaign}${pages}`;
}

export function touchLabel(t: TouchLike): string {
  if (t.kind === "email_click") return t.objectName ?? "an email";
  if (t.kind === "booking") return `meeting booked${t.objectName ? ` from ${t.objectName}` : ""}`;
  if (t.kind === "signup") return `sign-up${t.objectName ? ` on ${t.objectName}` : ""}`;
  if (t.kind === "referral") return "referral";
  const from = sourceWords(t);
  return from ? `visit from ${from}` : "visit";
}
