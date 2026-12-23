import type { Meeting } from "./types";

/** http(s) only: a link worth showing after the call is one a browser can open. Client-safe. */

const URL_RE = /https?:\/\/[^\s<>"'`]+/gi;

/** Almost always sentence punctuation, not the URL's. */
const TRAILING_PUNCT = /[.,;:!?…]+$/;

function extractUrls(text: string): string[] {
  const out: string[] = [];
  for (const match of text.matchAll(URL_RE)) {
    let url = match[0].replace(TRAILING_PUNCT, "");
    // Only when the URL has no open paren: "(see https://a.test/x)" ends a sentence, en.wikipedia.org/…_(film)
    // ends a path.
    while (
      url.endsWith(")") &&
      (url.match(/\(/g) ?? []).length < (url.match(/\)/g) ?? []).length
    ) {
      url = url.slice(0, -1).replace(TRAILING_PUNCT, "");
    }
    // A bare "https://" never becomes a link.
    if (/^https?:\/\/./i.test(url)) out.push(url);
  }
  return out;
}

export interface TextSpan {
  type: "text" | "link";
  value: string;
}

/** The trimming rules of `extractUrls`, so the link clicked is the one the list carries. */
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

/** Chat first, then the transcript, each in timeline order, deduped exactly. */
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
