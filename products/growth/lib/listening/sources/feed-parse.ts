import { clip, decodeEntities, textOfHtml } from "./text";

/**
 * At most 300 characters of an entry's summary, never the full text. It scans with `indexOf`, never a backtracking
 * pattern over the body, so a hostile feed costs time in proportion to its size. Pure.
 */

export const SUMMARY_MAX = 300;

export interface FeedEntry {
  id: string;
  link: string;
  title: string | null;
  summary: string | null;
  links: string[];
  /** Never later than the moment it was read; null when the feed gives none. */
  published: Date | null;
  /**
   * For the social composer's drafts: the entry's whole text and its pictures' https addresses. Listening keeps
   * neither.
   */
  content?: string | null;
  pictures?: string[];
}

export const CONTENT_MAX = 20_000;
const PICTURES_MAX = 4;

export interface Feed {
  kind: "rss" | "atom";
  title: string;
  language: string | null;
  rights: string | null;
  entries: FeedEntry[];
}

const isNameEnd = (c: string | undefined) => c === undefined || c === ">" || c === "/" || c === " " || c === "\t" || c === "\n" || c === "\r";

function unwrap(s: string): string {
  let out = "";
  let pos = 0;
  for (;;) {
    const at = s.indexOf("<![CDATA[", pos);
    if (at < 0) return out + s.slice(pos);
    const end = s.indexOf("]]>", at + 9);
    if (end < 0) return out + s.slice(pos, at) + s.slice(at + 9);
    out += s.slice(pos, at) + s.slice(at + 9, end);
    pos = end + 3;
  }
}

function elements(xml: string, lower: string, name: string, limit = Number.POSITIVE_INFINITY): Array<{ tag: string; inner: string; end: number }> {
  const out: Array<{ tag: string; inner: string; end: number }> = [];
  const open = `<${name.toLowerCase()}`;
  const close = `</${name.toLowerCase()}`;
  let pos = 0;
  while (out.length < limit) {
    let at = lower.indexOf(open, pos);
    while (at >= 0 && !isNameEnd(lower[at + open.length])) at = lower.indexOf(open, at + 1);
    if (at < 0) break;
    const tagEnd = lower.indexOf(">", at);
    if (tagEnd < 0) break;
    const tag = xml.slice(at, tagEnd + 1);
    if (xml[tagEnd - 1] === "/") {
      out.push({ tag, inner: "", end: tagEnd + 1 });
      pos = tagEnd + 1;
      continue;
    }
    const closeAt = lower.indexOf(close, tagEnd + 1);
    if (closeAt < 0) break;
    const closeEnd = lower.indexOf(">", closeAt);
    out.push({ tag, inner: xml.slice(tagEnd + 1, closeAt), end: closeEnd < 0 ? xml.length : closeEnd + 1 });
    pos = closeEnd < 0 ? xml.length : closeEnd + 1;
  }
  return out;
}

function openingTag(xml: string, name: string): string {
  const lower = xml.toLowerCase();
  let at = lower.indexOf(`<${name}`);
  while (at >= 0 && !isNameEnd(lower[at + name.length + 1])) at = lower.indexOf(`<${name}`, at + 1);
  const end = at < 0 ? -1 : xml.indexOf(">", at);
  return end < 0 ? "" : xml.slice(at, end + 1);
}

/** The first element of this name in the block: its inner XML (CDATA unwrapped), or null. */
function inner(block: string, name: string): string | null {
  const [first] = elements(block, block.toLowerCase(), name, 1);
  return first ? unwrap(first.inner) : null;
}

function words(block: string, ...names: string[]): string | null {
  for (const name of names) {
    const raw = inner(block, name);
    if (raw === null) continue;
    // Escaped markup (`&lt;p&gt;`) is read once more as markup; markup inside CDATA is markup already.
    const text = textOfHtml(raw.includes("&lt;") ? decodeEntities(raw) : raw).text;
    if (text) return text;
  }
  return null;
}

/** Https only. */
function picturesOf(block: string): string[] {
  const lower = block.toLowerCase();
  const out: string[] = [];
  const add = (u: string | null) => {
    const v = u?.trim();
    if (v && /^https:\/\//i.test(v) && !out.includes(v)) out.push(v);
  };
  for (const e of elements(block, lower, "enclosure")) if ((attr(e.tag, "type") ?? "").startsWith("image/")) add(attr(e.tag, "url"));
  for (const e of elements(block, lower, "media:content")) if ((attr(e.tag, "medium") ?? "") === "image" || (attr(e.tag, "type") ?? "").startsWith("image/")) add(attr(e.tag, "url"));
  for (const e of elements(block, lower, "media:thumbnail")) add(attr(e.tag, "url"));
  for (const name of ["content:encoded", "content", "description", "summary"]) {
    const raw = inner(block, name);
    if (!raw) continue;
    const html = raw.includes("&lt;") ? decodeEntities(raw) : raw;
    for (const m of html.matchAll(/<img\b[^>]*>/gi)) add(attr(m[0], "src"));
  }
  return out.slice(0, PICTURES_MAX);
}

function contentOf(block: string, ...names: string[]): string | null {
  const text = words(block, ...names);
  return text ? clip(text, CONTENT_MAX) : null;
}

function linksIn(block: string, name: string): string[] {
  const raw = inner(block, name);
  if (!raw) return [];
  return textOfHtml(raw.includes("&lt;") ? decodeEntities(raw) : raw).links;
}

/** A tag is short: its scan is bounded by its own length. */
const attr = (tag: string, name: string): string | null => {
  const m = tag.match(new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, "i"));
  return m ? decodeEntities(m[2] ?? m[3] ?? "") : null;
};

/** Never later than `now`: a feed's clock running ahead does not make a story newer than now. */
function dateOf(raw: string | null, now: Date): Date | null {
  if (!raw) return null;
  const t = Date.parse(raw.trim());
  return Number.isFinite(t) ? new Date(Math.min(t, now.getTime())) : null;
}

const http = (s: string | null | undefined): string | null => (s && /^https?:\/\//i.test(s.trim()) ? s.trim() : null);

/** The feed in this text, or null when it is not an RSS or Atom feed. */
export function parseFeed(xml: string, now: Date = new Date()): Feed | null {
  const head = xml.slice(0, 4000);
  const lowerHead = head.toLowerCase();
  if (lowerHead.includes("<feed") && /xmlns\s*=\s*["']http:\/\/www\.w3\.org\/2005\/atom["']/i.test(head)) return parseAtom(xml, now);
  if (lowerHead.includes("<rss") || lowerHead.includes("<rdf:rdf")) return parseRss(xml, now);
  return null;
}

export function charsetOf(bytes: Uint8Array, contentType: string | undefined): string {
  const prolog = new TextDecoder("latin1").decode(bytes.slice(0, 200));
  const declared = prolog.match(/^\s*<\?xml[^>]*\bencoding\s*=\s*["']([\w.:-]+)["']/i)?.[1] ?? contentType?.match(/charset\s*=\s*"?([\w.:-]+)/i)?.[1];
  if (!declared) return "utf-8";
  try {
    new TextDecoder(declared);
    return declared.toLowerCase();
  } catch {
    return "utf-8";
  }
}

export const feedText = (bytes: Uint8Array, contentType?: string): string => new TextDecoder(charsetOf(bytes, contentType)).decode(bytes);

function parseRss(xml: string, now: Date): Feed {
  const lower = xml.toLowerCase();
  const items = elements(xml, lower, "item");
  const firstItem = items.length ? lower.indexOf(items[0]!.tag.toLowerCase()) : -1;
  const channel = firstItem >= 0 ? xml.slice(0, firstItem) : xml;
  return {
    kind: "rss",
    title: words(channel, "title") ?? "",
    language: inner(channel, "language")?.trim() || inner(channel, "dc:language")?.trim() || null,
    rights: words(channel, "copyright", "dc:rights"),
    entries: items.flatMap(({ tag, inner: item }): FeedEntry[] => {
      const link = http(words(item, "link")) ?? http(attr(tag, "rdf:about"));
      const guid = inner(item, "guid")?.trim();
      const id = (guid ? decodeEntities(guid) : null) ?? link;
      if (!id || !link) return [];
      const summary = words(item, "description", "content:encoded");
      return [
        {
          id,
          link,
          title: words(item, "title"),
          summary: summary ? clip(summary, SUMMARY_MAX) : null,
          links: [...new Set([link, ...linksIn(item, "description")])],
          published: dateOf(inner(item, "pubDate") ?? inner(item, "dc:date"), now),
          content: contentOf(item, "content:encoded", "description"),
          pictures: picturesOf(item),
        },
      ];
    }),
  };
}

function parseAtom(xml: string, now: Date): Feed {
  const lower = xml.toLowerCase();
  const entries = elements(xml, lower, "entry");
  const firstEntry = entries.length ? lower.indexOf(entries[0]!.tag.toLowerCase()) : -1;
  const feed = firstEntry >= 0 ? xml.slice(0, firstEntry) : xml;
  const linkOf = (block: string): string | null => {
    const tags = elements(block, block.toLowerCase(), "link").map((l) => l.tag);
    const alternate = tags.find((t) => (attr(t, "rel") ?? "alternate") === "alternate");
    return http(attr(alternate ?? tags[0] ?? "", "href"));
  };
  return {
    kind: "atom",
    title: words(feed, "title") ?? "",
    language: attr(openingTag(feed, "feed"), "xml:lang"),
    rights: words(feed, "rights"),
    entries: entries.flatMap(({ inner: entry }): FeedEntry[] => {
      const link = linkOf(entry);
      const id = inner(entry, "id")?.trim() || link;
      if (!id || !link) return [];
      const summary = words(entry, "summary", "content");
      return [
        {
          id: decodeEntities(id),
          link,
          title: words(entry, "title"),
          summary: summary ? clip(summary, SUMMARY_MAX) : null,
          links: [...new Set([link, ...linksIn(entry, "summary"), ...linksIn(entry, "content")])],
          published: dateOf(inner(entry, "published") ?? inner(entry, "updated"), now),
          content: contentOf(entry, "content", "summary"),
          pictures: picturesOf(entry),
        },
      ];
    }),
  };
}

/**
 * Whether a feed's rights line forbids what listening does with it (a headline, a short extract and a link, kept a
 * while and counted). "All rights reserved" alone does not: it is on nearly every feed and names no use. A line that
 * keeps the feed to personal or non-commercial use, forbids reuse, redistribution or republishing (without
 * permission), or carries a Creative Commons NonCommercial or NoDerivatives licence, does (Google News' own feed says
 * it is "solely for ... personal, non-commercial use"). The usual wordings of a reuse ban count too: "no reproduction",
 * "may not be reproduced", "no part of this ... may be reproduced", "reproduction prohibited" (seams' rights Low); a
 * licence that allows reproduction (CC BY, CC BY-SA) never does.
 */
export function rightsForbidReuse(rights: string | null): boolean {
  if (!rights) return false;
  return [
    /personal,?\s*non-?\s*commercial/i,
    /non-?\s*commercial\s+(use|purposes)/i,
    /\bnon-?commercial\b/i,
    /\bCC[\s-]+BY(?:[\s-]+SA)?[\s-]+(?:NC|ND)\b/i,
    /\bNoDerivatives\b|\bNoDerivs\b/i,
    /personal use only/i,
    /solely for[^.]*personal/i,
    /not (?:be )?(?:for )?(?:commercial|reuse|redistribut|republish|reproduc)/i,
    /not to be (?:reused|redistributed|republished|reproduced)/i,
    /may (?:not )?be (?:reused|redistributed|republished|reproduced)(?: or (?:reused|redistributed|republished|reproduced))? (?:only )?(?:with|without) (?:prior )?(?:written )?permission/i,
    /may not be (?:reused|redistributed|republished|reproduced)/i,
    /\bno (?:reproduction|reuse|redistribution|republication|republishing)\b/i,
    /\bno part of\b[^.]{0,80}?\bmay be (?:reproduced|republished|redistributed|reused)/i,
    /\breproduction\b[^.]{0,40}?\b(?:prohibited|forbidden|not permitted|only with (?:prior )?(?:written )?permission)\b/i,
    /prohibited from (?:reuse|redistribution)/i,
  ].some((re) => re.test(rights));
}

