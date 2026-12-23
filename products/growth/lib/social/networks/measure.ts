import { parse } from "tldts";
import type { AccountLimits } from "./types";

/**
 * Graphemes for Bluesky, code points for Instagram, UTF-16 units for LinkedIn and Facebook, Mastodon's weighting (an
 * address counts as the server's `characters_reserved_per_url`, `@name@server` as `@name`) and X's (`xLength`).
 * Client-safe.
 */

let segmenter: Intl.Segmenter | null = null;
export function graphemes(text: string): number {
  segmenter ??= new Intl.Segmenter(undefined, { granularity: "grapheme" });
  let n = 0;
  for (const _ of segmenter.segment(text)) n++;
  return n;
}

export const codePoints = (text: string): number => [...text].length;
export const utf16 = (text: string): number => text.length;
export const utf8Bytes = (text: string): number => new TextEncoder().encode(text).length;

export const URL_IN_TEXT = /https?:\/\/[^\s<>"]+[^\s<>".,;:!?)\]'"]/g;
const REMOTE_MENTION = /(^|[^\w])(@[\w.]+)@[\w.-]+\.[a-z]{2,}/gi;

export function mastodonLength(text: string, limits?: AccountLimits | Record<string, unknown>): number {
  const reserved = typeof (limits as AccountLimits | undefined)?.urlLength === "number" ? (limits as AccountLimits).urlLength! : 23;
  const counted = text.replace(URL_IN_TEXT, "x".repeat(reserved)).replace(REMOTE_MENTION, "$1$2");
  return codePoints(counted);
}

/**
 * The text in NFC; every address 23, however long; every emoji 2; 1 for Latin and most other alphabets (`X_LIGHT`), 2
 * for every other code point. Written here rather than taken from `twitter-text`, whose last release (2020) has an
 * old list of endings and emoji: its extractor rule is followed, with `tldts` for the endings.
 */
export function xLength(text: string): number {
  const words = text.normalize();
  let n = 0;
  let from = 0;
  for (const [start, end] of xAddresses(words)) {
    n += xPlain(words.slice(from, start)) + X_ADDRESS;
    from = end;
  }
  return n + xPlain(words.slice(from));
}

const X_ADDRESS = 23;
const X_LIGHT: ReadonlyArray<readonly [number, number]> = [[0, 4351], [8192, 8205], [8208, 8223], [8242, 8247]];
const PICTOGRAPH = "\\p{Extended_Pictographic}[\\uFE0F\\p{Emoji_Modifier}]*";
const EMOJI = new RegExp(`(\\p{Regional_Indicator}{2}|[#*0-9]\\uFE0F?\\u20E3|${PICTOGRAPH}(?:[\\u{E0020}-\\u{E007F}]+)?(?:\\u200D${PICTOGRAPH})*)`, "gu");

function xPlain(text: string): number {
  let n = 0;
  // Splitting on a captured pattern puts the emoji at the odd places.
  text.split(EMOJI).forEach((part, i) => {
    // A bare © or ® is a sign, not an emoji.
    if (i % 2 && part !== "©" && part !== "®") n += 2;
    else
      for (const c of part) {
        const at = c.codePointAt(0)!;
        n += X_LIGHT.some(([low, high]) => at >= low && at <= high) ? 1 : 2;
      }
  });
  return n;
}

// The address rules below follow `twitter-text` 3.1's extractor, which X's own composer runs, rule for rule.
const ACCENTS = "\\u00C0-\\u00D6\\u00D8-\\u00F6\\u00F8-\\u024F\\u0253\\u0254\\u0256\\u0257\\u0259\\u025B\\u0263\\u0268\\u026F\\u0272\\u0289\\u028B\\u02BB\\u0300-\\u036F\\u1E00-\\u1EFF";
/** `"` and a backtick included, as X has it. */
const DOMAIN_CHAR = "[^!'#%&()*+,\\-./:;<=>?@\\[\\]^_{|}~$\\\\\\t-\\r \\x85\\xA0\\u1680\\u180E\\u2000-\\u200A\\u2028\\u2029\\u202F\\u205F\\u3000\\uFFFE\\uFEFF\\uFFFF\\u202A-\\u202E\\u061C\\u200E\\u200F\\u2066-\\u2069]";
const LABEL = `${DOMAIN_CHAR}(?:[_-]*${DOMAIN_CHAR})*`;
/** As long as they run; the ending is found after (`xHost`). */
const CHAIN = new RegExp(`(?:${LABEL}\\.)+${LABEL}`, "iy");
const SCHEME = /https?:\/\//iy;
const SCHEME_AHEAD = /https?:\/\//gi;
/** Not after a letter or digit of ASCII, `@`, `$` or `#`. */
const BAD_BEFORE = /[A-Za-z0-9@＠$#＃\uFFFE\uFEFF\uFFFF]/;
/** Without a scheme, not after these either. */
const BAD_BEFORE_BARE = /[-_./]/;
const ASCII_DOMAIN = new RegExp(`[-a-z0-9${ACCENTS}]+\\.`, "iy");
const PATH_CHAR = `[a-z0-9\\u0400-\\u04FF!*';:=+,.$/%#\\[\\]\\-\\u2013_~@|&${ACCENTS}]`;
const IN_BRACKETS = `\\((?:${PATH_CHAR}+|${PATH_CHAR}*\\(${PATH_CHAR}+\\)${PATH_CHAR}*)\\)`;
const PORT = /:[0-9]+/y;
const PATH = new RegExp(`\\/(?:${PATH_CHAR}|${IN_BRACKETS})*`, "iy");
const PATH_END = new RegExp(`[+\\-a-z0-9\\u0400-\\u04FF=_#/)${ACCENTS}]`, "i");
const QUERY = /\?[a-z0-9!?*'@();:&=+$/%#[\]\-_.,~|]*/iy;
const QUERY_END = /[a-z0-9\-_&=#/]/i;
const TCO = /^https?:\/\/t\.co\/([a-z0-9]+)(?:\?[a-z0-9!?*'@();:&=+$/%#[\]\-_.,~|]*[a-z0-9\-_&=#/])?/i;
const MAX_URL = 4096;

const sticky = (re: RegExp, text: string, at: number): string => {
  re.lastIndex = at;
  return re.exec(text)?.[0] ?? "";
};
const trimTo = (s: string, end: RegExp): string => {
  let i = s.length;
  while (i > 0 && !end.test(s[i - 1]!)) i--;
  return s.slice(0, i);
};
const isEnding = (tld: string): boolean => parse(`a.${tld.toLowerCase()}`).isIcann === true;

/**
 * An ending is a whole label or the start of one (`example.comは` ends at `.com`). `after` is the character after the
 * last label. The label before the ending holds no `_`. "" for none.
 */
function xHost(labels: string[], after: string): string {
  for (let k = labels.length; k > 1; k--) {
    if (labels[k - 2]!.includes("_")) continue;
    const last = labels[k - 1]!;
    const ascii = /^(?:xn--[-0-9a-z]+|[a-z]+)/i.exec(last)?.[0];
    // An ending in another alphabet (`.рф`, `.中国`) may be followed by more letters of it.
    const tries = ascii ? [ascii] : Array.from({ length: Math.min(last.length, 24) }, (_, i) => last.slice(0, last.length - i));
    for (const tld of tries) {
      const next = last[tld.length] ?? (k === labels.length ? after : ".");
      if (!/[0-9a-z@+-]/i.test(next) && isEnding(tld)) return [...labels.slice(0, k - 1), tld].join(".");
    }
  }
  return "";
}

/** `日本example.com` holds `example.com`. As `[start, end]`. */
function asciiDomains(host: string): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (let i = 0; i < host.length; ) {
    const labels: string[] = [];
    let at = i;
    for (let l = sticky(ASCII_DOMAIN, host, at); l; l = sticky(ASCII_DOMAIN, host, at)) {
      labels.push(l.slice(0, -1));
      at += l.length;
    }
    const rest = /^(?:xn--[-0-9a-z]+|[a-z]+)/i.exec(host.slice(at))?.[0];
    const found = labels.length && rest ? xHost([...labels, rest], host[at + rest.length] ?? "") : "";
    if (found) {
      out.push([i, i + found.length]);
      i += found.length;
    } else i++;
  }
  return out;
}

interface Found {
  start: number;
  /** The next search starts there, even where the address counted ends earlier. */
  end: number;
  scheme: string;
  host: string;
  path: string;
}

/** The match that starts at `at` (the scheme, then the domain), or null. */
function matchAt(text: string, at: number): Found | null | { skipTo: number } {
  const scheme = sticky(SCHEME, text, at);
  const from = at + scheme.length;
  const chain = sticky(CHAIN, text, from);
  if (!chain) return null;
  const host = xHost(chain.split("."), text[from + chain.length] ?? "");
  // No start inside a chain of labels that has no ending can find one.
  if (!host) return scheme ? null : { skipTo: from + chain.length };
  let end = from + host.length;
  end += sticky(PORT, text, end).length;
  const rawPath = sticky(PATH, text, end);
  const path = rawPath ? rawPath.slice(0, Math.max(1, trimTo(rawPath, PATH_END).length)) : "";
  end += path.length;
  QUERY.lastIndex = end;
  end += trimTo(QUERY.exec(text)?.[0] ?? "", QUERY_END).length;
  return { start: at, end, scheme, host, path };
}

function xAddresses(text: string): Array<[number, number]> {
  const found: Array<[number, number]> = [];
  if (!text.includes(".")) return found;
  let from = 0;
  while (from < text.length) {
    // At the very start of the words X tries after the first character before trying from it.
    let m: Found | null = null;
    for (let at = from; at < text.length && !m; ) {
      const order = at === 0 ? [1, 0] : [at];
      let skipTo = at + 1;
      for (const s of order) {
        if (s > text.length || (from > 0 && s <= from) || (s > 0 && BAD_BEFORE.test(text[s - 1]!))) continue;
        const got = matchAt(text, s);
        if (got && "skipTo" in got) {
          if (s === at) skipTo = Math.max(skipTo, got.skipTo);
        } else if (got) {
          m = got;
          break;
        }
      }
      if (m) break;
      // A skip never passes a scheme, which starts a new address.
      SCHEME_AHEAD.lastIndex = at + 1;
      const scheme = SCHEME_AHEAD.exec(text);
      at = scheme && scheme.index < skipTo ? scheme.index : skipTo;
    }
    if (!m) break;
    from = m.end;
    const before = text[m.start - 1] ?? "";
    if (m.end - m.start > MAX_URL) continue;
    if (m.scheme) {
      const whole = text.slice(m.start, m.end);
      const tco = TCO.exec(whole);
      if (tco && tco[1]!.length > 40) continue;
      found.push([m.start, tco ? m.start + tco[0].length : m.end]);
      continue;
    }
    if (BAD_BEFORE_BARE.test(before)) continue;
    const inside = asciiDomains(m.host);
    if (!inside.length) continue;
    inside.forEach(([a, b], i) => found.push([m.start + a, i === inside.length - 1 && m.path ? m.end : m.start + b]));
  }
  return found;
}
