/**
 * Tags are written before the post is saved, so the person approves the link as it will go. A link that already
 * carries a tag of its own keeps it; a link to anywhere else is left alone.
 */

export interface PostTagging {
  hosts: readonly string[];
  network: string;
  campaign: string | null;
  postId: string;
}

const URLS = /https?:\/\/[^\s<>"')\]]+/gi;

export function toTrackedSite(address: string, hosts: readonly string[]): boolean {
  try {
    const host = new URL(address).hostname.toLowerCase();
    return hosts.some((h) => host === h || host.endsWith(`.${h}`));
  } catch {
    return false;
  }
}

export function tagAddress(address: string, t: PostTagging): string {
  // Trailing punctuation belongs to the sentence, not the address.
  const tail = /[.,;:!?]+$/.exec(address)?.[0] ?? "";
  const bare = tail ? address.slice(0, -tail.length) : address;
  if (!toTrackedSite(bare, t.hosts)) return address;
  const url = new URL(bare);
  const add = (k: string, v: string | null) => {
    if (v && !url.searchParams.has(k)) url.searchParams.set(k, v);
  };
  add("utm_source", t.network);
  add("utm_medium", "social");
  add("utm_campaign", t.campaign);
  add("utm_content", t.postId);
  return `${url.toString()}${tail}`;
}

export function tagPostText(text: string, t: PostTagging): string {
  return text.replace(URLS, (m) => tagAddress(m, t));
}

export function hasTaggableLink(text: string, hosts: readonly string[]): boolean {
  return (text.match(URLS) ?? []).some((m) => toTrackedSite(m.replace(/[.,;:!?]+$/, ""), hosts));
}

export const campaignTagOf = (name: string): string | null =>
  name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60) || null;
