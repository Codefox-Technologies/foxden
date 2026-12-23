import { Icon } from "@/packages/brand/react/icons";
import { hasServiceMark, ServiceMark, type ServiceMarkId } from "@/packages/brand/react/ServiceMark";
import { NETWORKS } from "@/lib/social/networks";
import type { NetworkId } from "@/lib/social/networks/types";

export type AdChannel = "google_ads" | "meta_ads" | "linkedin_ads" | "microsoft_ads";
/** Growth's networks, email, or an ad platform. */
export type Channel = NetworkId | "email" | AdChannel;

const AD_NAMES: Readonly<Record<AdChannel, string>> = { google_ads: "Google Ads", meta_ads: "Meta", linkedin_ads: "LinkedIn", microsoft_ads: "Microsoft Advertising" };
const AD_MARKS: Readonly<Record<AdChannel, ServiceMarkId>> = { google_ads: "google_ads", meta_ads: "meta", linkedin_ads: "linkedin", microsoft_ads: "microsoft" };
const isAd = (c: Channel): c is AdChannel => c in AD_NAMES;

export type NetworkMarkSize = "sm" | "md" | "lg";
const PX: Record<NetworkMarkSize, number> = { sm: 12, md: 14, lg: 18 };

export const channelName = (c: Channel): string => (c === "email" ? "Email" : isAd(c) ? AD_NAMES[c] : NETWORKS[c].label);

/**
 * A network posted to by hand wears its own logo when the library has one for the name its person gave
 * ("WhatsApp Channel").
 */
const markOfName = (name: string | undefined): ServiceMarkId | null => {
  const first = (name ?? "").trim().toLowerCase().split(/\s+/)[0] ?? "";
  return first && hasServiceMark(first) ? first : null;
};

export interface NetworkMarkProps {
  channel: Channel;
  /** For another network (posted to by hand), the name its person gave it. */
  named?: string;
  /** sm 12px (a chip), md 14px (a card), lg 18px (a heading). */
  size?: NetworkMarkSize;
}

/** Decorative: the words beside it, or the group it sits in, name the channel. */
export function NetworkMark({ channel, size = "md", named }: NetworkMarkProps) {
  const px = PX[size];
  const own = channel === "other" ? markOfName(named) : null;
  return (
    <span className="growth-net" data-channel={channel} data-size={size}>
      {own ? (
        <ServiceMark service={own} size={px} />
      ) : channel === "email" || channel === "other" ? (
        // Another network (posted to by hand) has no logo to draw: the account beside it says which one it is.
        <Icon name={channel === "email" ? "mail" : "globe"} size={px} aria-hidden="true" />
      ) : (
        <ServiceMark service={isAd(channel) ? AD_MARKS[channel] : channel} size={px} />
      )}
    </span>
  );
}

export interface NetworkMarksProps {
  channels: readonly Channel[];
  size?: NetworkMarkSize;
  ringed?: boolean;
  /** Overrides the group's accessible name (its channels' names, joined, by default). */
  label?: string;
  /**
   * The name another network (posted to by hand) was given, so it wears its own logo where the library has
   * one.
   */
  otherName?: string;
}

export function NetworkMarks({ channels, size = "md", ringed = false, label, otherName }: NetworkMarksProps) {
  if (!channels.length) return null;
  const names = channels.map(channelName);
  const said = label ?? (names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : (names[0] ?? ""));
  return (
    <span className="growth-nets" data-ringed={ringed || undefined} role="img" aria-label={said}>
      {channels.map((c) => <NetworkMark key={c} channel={c} size={size} named={c === "other" ? otherName : undefined} />)}
    </span>
  );
}
