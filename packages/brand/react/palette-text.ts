/**
 * Text the smart palette draws from somebody else's words (an app's raw answer, the agent's reply): which
 * links may be live, and where they are. Pure and dependency-free, so a test imports it as it is. The caller
 * puts every `text` token in the page as text (React escapes it); nothing here ever produces HTML.
 */

/** The absolute http(s) URL as the browser would resolve it, or null: `javascript:`, `data:` and the rest are never links. */
export function safeHref(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 2000) return null;
  const trimmed = value.trim();
  if (!/^https?:\/\//i.test(trimmed)) return null;
  try {
    const url = new URL(trimmed);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
  } catch {
    return null;
  }
}

export type TextToken = { type: "text"; text: string } | { type: "link"; text: string; href: string };

// `[text](url)` first, so a bare URL inside one is never taken twice; then a bare URL.
const LINKS = /\[([^\]\n]{1,200})\]\(([^)\s]{1,2000})\)|https?:\/\/[^\s<>[\]]+/gi;
const TRAILING = /[.,;:!?'"”’)\]]+$/;

/** Splits `text` into plain runs and links: `[text](url)` and bare URLs, http(s) only. An unsafe `[text](url)` stays as written. */
export function linkify(text: string): TextToken[] {
  const tokens: TextToken[] = [];
  let last = 0;
  const push = (token: TextToken) => {
    const before = tokens.at(-1);
    if (token.type === "text" && before?.type === "text") before.text += token.text;
    else if (token.text) tokens.push(token);
  };
  for (const match of text.matchAll(LINKS)) {
    const start = match.index ?? 0;
    push({ type: "text", text: text.slice(last, start) });
    last = start + match[0].length;
    if (match[2] !== undefined) {
      const href = safeHref(match[2]);
      push(href ? { type: "link", text: match[1] ?? href, href } : { type: "text", text: match[0] });
      continue;
    }
    // A sentence's full stop is not part of the address.
    let raw = match[0];
    const tail = raw.match(TRAILING)?.[0] ?? "";
    // Keep a ")" that closes a "(" inside the URL (a wikipedia address).
    const keep = tail.startsWith(")") && raw.includes("(") ? 1 : 0;
    raw = raw.slice(0, raw.length - tail.length + keep);
    last = start + raw.length;
    const href = safeHref(raw);
    push(href ? { type: "link", text: raw, href } : { type: "text", text: raw });
  }
  push({ type: "text", text: text.slice(last) });
  return tokens;
}

/**
 * A tool's refusal as a person reads it. Some apps answer an error as their JSON envelope (`{"error":{"code",
 * "message"}}`), which is right for a model and unreadable in the palette: the envelope's `message` is shown instead.
 * Anything else is shown as it came.
 */
export function errorText(text: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return text;
  }
  const error = parsed && typeof parsed === "object" ? (parsed as { error?: unknown }).error : null;
  const message = error && typeof error === "object" ? (error as { message?: unknown }).message : null;
  return typeof message === "string" && message.trim() ? message : text;
}
