import { normalizeCompanyName } from "@/common/normalize";

/**
 * Reading the outbound agents' Slack posts: what kind each one is, which leads
 * it links, and its text as a person reads it. Pure, so the service and its
 * tests share one reading and none of it needs Slack or a database.
 *
 * The shapes are the team's own agent's, and how each begins is data
 * (`outbound_agent_post_formats`, the configuration plan's Day 8): a nightly
 * summary whose head is followed by a weekday, a weekly readout, a page on one
 * lead, and its replies to the team. Codefox's agent writes "SDR · <weekday
 * date>", "SDR readout" and "Pre-sit page · <company> · <url>" (migration 0199).
 * The team's
 * feedback is a person posting a lead's Fennec link with their notes, or the
 * same sent from a lead page, which the bot posts on the person's behalf.
 *
 * Text is not identity: anyone can start a post with the nightly head, and any bot or
 * workflow in the channel can write "feedback from Bastian via Fennec". So the
 * agent's kinds need a bot author, and a post counts as sent through Fennec
 * only when Fennec's own record of what it posted says so (the service checks).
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
 * A head as a pattern: a space is any run of spaces and a separator (·, • or |)
 * any of the three with spaces or none around it, so "SDR ·" reads "SDR | Wed"
 * as it always did. Null for a blank head.
 */
export function headPattern(head: string): string | null {
  const words = (part: string) => part.trim().split(/\s+/).filter(Boolean).map(escapeRegExp).join("\\s+");
  const pattern = head.trim().split(SEPARATOR).map(words).join("\\s*[·•|]\\s*");
  return pattern ? `^${pattern}` : null;
}

/**
 * The three kinds' tests. A head ends at a word's end, as `\b` did after a
 * word, and also after a head ending in punctuation. The nightly head is
 * followed by a weekday: a person's "SDR - <lead link> wrong person" is
 * feedback, not the summary.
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
 * Whether a post's first line is the one Fennec writes for a person's
 * feedback. Only a claim: the service keeps it when Fennec's notes hold that
 * post, and reads it as anyone else's post otherwise.
 */
export function saysFromFennec(text: string): boolean {
  return FROM_FENNEC.test(firstLine(text));
}

/**
 * What a post is, from its text, whether a bot wrote it, and whether Fennec
 * sent it for a person (`viaFennec`, known from Fennec's own records). A
 * person's post with the agent's head is a person's post: feedback when it
 * links a lead, else other.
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
 * The lead ids a post links on this instance: `<origin>/leads/<id>`, as Slack
 * writes a link (`<url|label>` or `<url>`). Another instance's link, or any
 * other page of this one, is not a lead of ours. In the order linked, once each.
 */
export function leadIdsIn(text: string, appOrigin: string): string[] {
  const origin = escapeRegExp(appOrigin.replace(/\/+$/, ""));
  const found = text.matchAll(new RegExp(`<${origin}/leads/(lead_[A-Za-z0-9]+)(?=[|>/?#])`, "gi"));
  return [...new Set([...found].map((m) => m[1]!))];
}

/** The `<@U…>` user mentions in a post, so their names can be looked up first. */
export function mentionedUsers(text: string): string[] {
  return [...new Set([...text.matchAll(/<@([A-Z0-9]+)(?:\|[^>]*)?>/g)].map((m) => m[1]!))];
}

/**
 * A post's text as a person reads it: a link as its label with the address
 * after it, a mention as the name, then Slack's three escapes undone. What
 * comes back is still somebody else's words, and is handed on as data.
 */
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
 * Whether a post names a company: any of its names (the company's own, or a
 * curated alias), as whole words, case and punctuation aside. Names are
 * compared the way company dedup compares them (`normalizeCompanyName`), so
 * "Acme Ltd." in a post finds the company "ACME".
 *
 * ponytail: names under three characters never match, since "AB" is in
 * too many sentences to mean the company.
 */
export function namesCompany(text: string, names: readonly string[]): boolean {
  const words = ` ${normalizeCompanyName(text) ?? ""} `;
  return names.some((name) => {
    const key = normalizeCompanyName(name);
    return Boolean(key && key.length >= 3 && words.includes(` ${key} `));
  });
}
