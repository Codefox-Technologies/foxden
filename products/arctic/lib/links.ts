import type { Meeting } from "./types";

/**
 * URL extraction for the meeting page's "Links shared" list (#502).
 * Pure and client-safe: used by the meeting view, the MCP tools and the
 * markdown export. Deliberately http(s)-only — a chat "link" worth resurfacing
 * after the call is one a browser can open.
 */

const URL_RE = /https?:\/\/[^\s<>"'`]+/gi;

/** Trailing characters that are almost always sentence punctuation, not URL. */
const TRAILING_PUNCT = /[.,;:!?…]+$/;

/** Every http(s) URL in `text`, in order, with sentence punctuation trimmed. */
export function extractUrls(text: string): string[] {
  const out: string[] = [];
  for (const match of text.matchAll(URL_RE)) {
    let url = match[0].replace(TRAILING_PUNCT, "");
    // Trim a close-paren only when the URL itself doesn't carry the open —
    // "(see https://a.test/x)" ends a sentence, en.wikipedia.org/…_(film)
    // ends a path.
    while (
      url.endsWith(")") &&
      (url.match(/\(/g) ?? []).length < (url.match(/\)/g) ?? []).length
    ) {
      url = url.slice(0, -1).replace(TRAILING_PUNCT, "");
    }
    // Require something after the scheme's "://" so a bare "https://" (someone
    // starting to paste) never renders as a link.
    if (/^https?:\/\/./i.test(url)) out.push(url);
  }
  return out;
}

/** One run of a message: plain text, or a URL to render as an anchor. */
export interface TextSpan {
  type: "text" | "link";
  value: string;
}

/**
 * Split a chat message into text and link spans for rendering, using the same
 * trimming rules as `extractUrls` — so the anchor a viewer clicks is exactly
 * the URL the "Links shared" list carries, with trailing punctuation left
 * behind as text.
 */
export function splitOnUrls(text: string): TextSpan[] {
  const spans: TextSpan[] = [];
  let last = 0;
  for (const match of text.matchAll(URL_RE)) {
    const url = extractUrls(match[0])[0];
    if (!url) continue;
    const start = match.index ?? 0;
    if (start > last) spans.push({ type: "text", value: text.slice(last, start) });
    spans.push({ type: "link", value: url });
    last = start + url.length;
  }
  if (last < text.length) spans.push({ type: "text", value: text.slice(last) });
  return spans;
}

/**
 * Every distinct link shared in the meeting: chat first (that's where links
 * are actually pasted — the headline case in #502), then any spoken into the
 * transcript, each in timeline order, deduped exactly.
 */
export function meetingSharedLinks(
  m: Pick<Meeting, "transcript" | "chatMessages">
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const add = (text: string) => {
    for (const url of extractUrls(text)) {
      if (!seen.has(url)) {
        seen.add(url);
        out.push(url);
      }
    }
  };
  for (const c of m.chatMessages ?? []) add(c.text);
  for (const s of m.transcript) add(s.text);
  return out;
}
