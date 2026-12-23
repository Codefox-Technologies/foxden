import { normalizeCompanyName } from "@/common/normalize";

/**
 * Pure. How the agent's posts begin is data (`outbound_agent_post_formats`). Text is not identity: anyone
 * can start a post with the nightly head, and any bot can write "feedback from a person via Fennec". So
 * the agent's kinds need a bot author, and a post counts as sent through Fennec only when Fennec's own
 * record says so (the service checks).
 */

export const POST_KINDS = ["nightly", "readout", "presit", "feedback", "agent_reply", "other"] as const;
export type PostKind = (typeof POST_KINDS)[number];

/** How each of the agent's own kinds of post begins (`outbound_agent_post_formats`); blank, it posts none of that kind. */
export interface PostFormats {
  nightly: string;
  readout: string;
  presit: string;
}

/** The first line of a post Fennec sends for a person: "<lead link> · feedback from <name> via Fennec". */
const FROM_FENNEC = / · feedback from .+ via Fennec\s*$/;
const SEPARATOR = /\s*[·•|]\s*/;

/**
 * A space is any run of spaces, and a separator (·, • or |) is any of the three with or without spaces
 * around it, so "SDR ·" reads "SDR | Wed". Null for a blank head.
 */
function headPattern(head: string): string | null {
  const words = (part: string) => part.trim().split(/\s+/).filter(Boolean).map(escapeRegExp).join("\\s+");
  const pattern = head.trim().split(SEPARATOR).map(words).join("\\s*[·•|]\\s*");
  return pattern ? `^${pattern}` : null;
}

/**
 * A head ends at a word's end or in punctuation. The nightly head must be followed by a weekday: a
 * person's "SDR - <lead link> wrong person" is feedback, not the summary.
 */
function headTests(formats: PostFormats): Array<[PostKind, RegExp]> {
  const test = (head: string, tail: string) => {
    const pattern = headPattern(head);
    return pattern ? new RegExp(pattern + tail, "i") : null;
  };
  return (
    [
      ["readout", test(formats.readout, "(?!\\w)")],
      ["nightly", test(formats.nightly, "\\s*(?:mon|tue|wed|thu|fri|sat|sun)")],
      ["presit", test(formats.presit, "(?!\\w)")],
    ] as Array<[PostKind, RegExp | null]>
  ).filter((t): t is [PostKind, RegExp] => t[1] !== null);
}

const firstLine = (text: string) => text.split("\n", 1)[0] ?? "";

/**
 * Only a claim: the service keeps it when Fennec's notes hold that post, and reads it as anyone else's
 * post otherwise.
 */
export function saysFromFennec(text: string): boolean {
  return FROM_FENNEC.test(firstLine(text));
}

/**
 * `viaFennec` comes from Fennec's own records. A person's post with the agent's head is a person's post:
 * feedback when it links a lead, else other.
 */
export function classifyPost(
  text: string,
  isBot: boolean,
  leadIds: readonly string[],
  viaFennec = false,
  formats: PostFormats = { nightly: "", readout: "", presit: "" },
): PostKind {
  if (viaFennec) return "feedback";
  // Slack's bold and quote marks are not part of the words: "*SDR · Tue*".
  const head = firstLine(text).replace(/^[\s*_~>`]+/, "");
  if (isBot) for (const [kind, re] of headTests(formats)) if (re.test(head)) return kind;
  if (!isBot && leadIds.length > 0) return "feedback";
  return isBot ? "agent_reply" : "other";
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * `<origin>/leads/<id>`, as Slack writes a link (`<url|label>` or `<url>`). Another instance's link is not
 * a lead of ours. In the order linked, once each.
 */
export function leadIdsIn(text: string, appOrigin: string): string[] {
  const origin = escapeRegExp(appOrigin.replace(/\/+$/, ""));
  const found = text.matchAll(new RegExp(`<${origin}/leads/(lead_[A-Za-z0-9]+)(?=[|>/?#])`, "gi"));
  return [...new Set([...found].map((m) => m[1]!))];
}

export function mentionedUsers(text: string): string[] {
  return [...new Set([...text.matchAll(/<@([A-Z0-9]+)(?:\|[^>]*)?>/g)].map((m) => m[1]!))];
}

/** The result is still somebody else's words, and is handed on as data. */
export function plainText(text: string, names: ReadonlyMap<string, string> = new Map()): string {
  return text
    .replace(/<([^<>]+)>/g, (_whole, inner: string) => {
      const bar = inner.indexOf("|");
      const target = bar >= 0 ? inner.slice(0, bar) : inner;
      const label = bar >= 0 ? inner.slice(bar + 1) : "";
      if (target.startsWith("@")) return `@${names.get(target.slice(1)) ?? (label || target.slice(1))}`;
      if (target.startsWith("#")) return `#${label || target.slice(1)}`;
      if (target.startsWith("!")) return label || `@${target.slice(1).split("^")[0]}`;
      const href = target.replace(/^mailto:/, "");
      return label && label !== target && label !== href ? `${label} (${href})` : href;
    })
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

/**
 * Text made safe to post: Slack reads `<`, `>` and `&` as markup, so a note
 * saying "<@channel>" or "a <b> c" would ping the room or lose its words.
 */
export function escapeMrkdwn(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/**
 * Whole words, compared as company dedup compares them (`normalizeCompanyName`). Names under three
 * characters never match: "AB" is in too many sentences.
 */
export function namesCompany(text: string, names: readonly string[]): boolean {
  const words = ` ${normalizeCompanyName(text) ?? ""} `;
  return names.some((name) => {
    const key = normalizeCompanyName(name);
    return Boolean(key && key.length >= 3 && words.includes(` ${key} `));
  });
}
