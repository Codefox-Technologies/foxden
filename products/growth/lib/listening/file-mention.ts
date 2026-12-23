import { z } from "zod";
import type { Refused } from "@/lib/access/manage";
import { publicLink } from "@/lib/watching/public-link";
import { fullAcct } from "./identity";
import type { Candidate } from "./sources/types";
import { urlKeyOf } from "./url-key";

const filing = z.strictObject({
  url: z.string().trim().max(2000),
  published_at: z.iso.datetime({ offset: true }),
  title: z.string().trim().min(1).max(1000).optional(),
  text: z.string().trim().min(1).max(5000).optional(),
  author_key: z.string().trim().max(300).optional(),
});

/** An author key is used only for the existing own and forgotten checks. */
function authorKey(raw: string): string | null {
  const parts = /^([a-z][a-z0-9_]{0,39}):@?([a-z0-9][a-z0-9_:.@-]*)$/i.exec(raw.normalize("NFKC"));
  if (!parts) return null;
  const network = parts[1]!.toLowerCase();
  const id = parts[2]!;
  if (network === "mastodon") return /^[^@]+@[^@]+$/.test(id) ? "mastodon:" + fullAcct(id, null) : null;
  return network + ":" + id;
}

/** Only a watch item's local terms can admit it. */
export function filedCandidate(input: unknown, now = new Date()): Candidate | Refused {
  const parsed = filing.safeParse(input);
  if (!parsed.success || !(parsed.data.title || parsed.data.text)) {
    return { error: "Give one public URL, published_at with a time zone and the title or text. Only author_key is optional beyond these fields." };
  }
  const { url: raw, published_at, title, text, author_key } = parsed.data;
  const link = publicLink(raw);
  if (!link) return { error: "Give a public HTTPS link with a domain name and no credentials." };
  link.hash = "";
  const url = link.href;
  const publishedAt = new Date(published_at);
  if (!(publishedAt <= now)) return { error: "Give the time this mention was published, up to now." };
  const key = author_key === undefined ? null : authorKey(author_key);
  if (author_key !== undefined && !key) return { error: "Give author_key as network:id, using the full account name for Mastodon." };
  const urlKey = urlKeyOf(url)!;
  return {
    remoteId: urlKey, url, urlKey, links: [url], publishedAt, title, words: text,
    author: key ? { key } : null,
    forgottenAs: key?.toLowerCase(),
  };
}
