import { clean, type DraftPayload } from "./prompt";

/**
 * A sentence the model wrote is taken out, wherever it sits, when it holds:
 * - a run of six or more words a customer said, matched over a whole block, so short sentences in a row are found
 * too;
 * - a web address, a bare domain, an email address or a phone number no trusted source holds;
 * - a request to send a password or another secret;
 * - a price or an offer the brief does not give.
 * A button keeps the model's link whole only when a trusted source holds that very link, query included; one that
 * matches only by host and path loses the model's query and fragment.
 */

export type CutKind = "customer" | "address" | "email" | "phone" | "secret" | "offer" | "signin" | "code";

/** Never named: what they wrote and their name are kept only for the company's keeping period, never on a draft. */
export const MENTION_WHO = "someone who wrote about you";
export const MENTION_NAMED = "the name of someone who wrote about you";

/**
 * Whole words, case aside; the handle with or without its @. A one-word name under four letters counts only with its
 * @, so a short common word never guts a draft.
 */
function namesMatcher(names: readonly string[]): RegExp | null {
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
  const parts = new Set<string>();
  for (const raw of names) {
    const name = raw.trim().replace(/^@/, "");
    if (!name) continue;
    const short = !/\s/.test(name) && [...name].length < 4;
    parts.add(short ? `@${esc(name)}` : `@?${esc(name)}`);
  }
  if (!parts.size) return null;
  return new RegExp(`(?<![\\p{L}\\p{N}_@.-])(?:${[...parts].join("|")})(?![\\p{L}\\p{N}_])`, "iu");
}

export interface Cut {
  kind: CutKind;
  sentence: string;
  who?: string;
}

const RUN = 6;
// Exported for the surveys' AI summary, which takes them out of customers' words before a model reads them.
export const URL_RE = /\bhttps?:\/\/[^\s<>"'()[\]]+|\bwww\.[^\s<>"'()[\]]+/gi;
export const EMAIL_RE = /[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+/gi;
/** Read after web and email addresses are taken out of the sentence, so neither is counted twice. */
const DOMAIN_RE = /\b(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}\b(?:\/[^\s<>"'()[\]]*)?/gi;
/** Nine or more digits, with spaces, dots, dashes or brackets between. */
export const PHONE_RE = /(?:\+|\b)\d[\d\s().-]{7,}\d\b/g;
const SECRET_RE =
  /\b(reply|respond|send|share|give|tell|email|text|confirm|enter|type|provide|update)\b[^.!?]{0,80}\b(passwords?|passcodes?|pins?|log-?in details|login|card numbers?|card details|bank details|security codes?|one-time codes?|verification codes?|account numbers?)\b/i;
/**
 * A sentence holding one that the brief does not hold is taken out, so a model talked into "your session has expired,
 * sign in again" writes nothing a visitor reads.
 */
const SIGNIN_RE = /\b(sign(?:ed)? ?in|log(?:ged)? ?in|sessions?|verify your account|passwords?|locked)\b/gi;
/** Code a reader's browser or app could run: no post or page sentence needs one. */
const CODE_RE = /<\/?[a-z!][a-z0-9-]*(?:\s[^<>]*)?>|<\s*script|javascript\s*:|data:text\/html|\bon[a-z]+\s*=\s*["']/i;
/** A bare percentage is a figure, not an offer. */
const PRICE_RE = /[£$€]\s?\d[\d,]*(?:\.\d+)?|\b\d+(?:\.\d+)?\s?%\s?(?:off|discount|savings?|cheaper|less)\b|\b(?:save|saving|up to)\s+\d+(?:\.\d+)?\s?%/gi;

const words = (s: string) =>
  s
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .split(/[^a-z0-9']+/)
    .map((w) => w.replace(/^'+|'+$/g, ""))
    .filter(Boolean);

function grams(s: string): string[] {
  const w = words(s);
  const out: string[] = [];
  for (let i = 0; i + RUN <= w.length; i++) out.push(w.slice(i, i + RUN).join(" "));
  return out;
}

export function linkKey(href: string): string | null {
  try {
    const u = new URL(/^www\./i.test(href) ? `https://${href}` : href);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    const path = u.pathname.replace(/\/+$/, "") || "/";
    return `${u.hostname.toLowerCase()}${path}`;
  } catch {
    return null;
  }
}

const hostOf = (domain: string): string => domain.split("/")[0]!.toLowerCase().replace(/^www\./, "");
const digits = (s: string) => s.replace(/\D/g, "");
const bareFigure = (n: string) => (n.match(/\d[\d,]*(?:\.\d+)?/)?.[0] ?? "").replace(/,/g, "").replace(/\.0+$/, "");
const trimUrl = (u: string) => u.replace(/[.,;:!?]+$/, "");

export interface ScreenOptions {
  /** Whether `{first_name}` stays a merge field (an email); elsewhere every brace is a placeholder. */
  merge?: boolean;
  /** Whether sign-in words the brief lacks, and code, take a sentence out (a post's and a page's body text). */
  signIn?: boolean;
  /**
   * Whether a sentence naming a mention's author goes (true by default). An answer to a mention goes to the person it
   * answers, and may thank them by name: false.
   */
  authors?: boolean;
}

export interface Screen {
  text(text: string): { kept: string; cuts: Cut[] };
  /** Screened together: a customer's run of words is found across the parts of one block. */
  parts(texts: readonly string[]): { kept: string[]; cut: boolean[]; cuts: Cut[] };
  /**
   * A trusted link whole (query included), or, matching one only by host and path, without the model's query and
   * fragment.
   */
  link(href: string): string | null;
  hidden: boolean;
}

export function screenFor(sources: DraftPayload["sources"], opts: ScreenOptions = {}): Screen {
  const merge = opts.merge ?? true;
  const inside = sources.material.filter((m) => m.material.kind === "page" && !m.material.outside_words).map((m) => [m.material.title, ...m.lines.map((l) => l.text)].join("\n"));
  // The person's and the team's own words count as given, with the links their plain text leaves out.
  const trustedText = [sources.brief, sources.pastEmail, sources.trusted ?? "", ...inside].join("\n");
  const trustedUrls = [...[...trustedText.matchAll(URL_RE)].map((m) => trimUrl(m[0])), ...sources.pastLinks, ...(sources.trustedLinks ?? [])];
  const briefSignIn = new Set([...`${sources.brief}\n${sources.trusted ?? ""}`.matchAll(SIGNIN_RE)].map((m) => m[0].toLowerCase().replace(/\s+/g, "")));
  const trustedLinks = new Set(trustedUrls.map(linkKey).filter((k): k is string => k !== null));
  const trustedWhole = new Set(trustedUrls.flatMap((u) => {
    try {
      return [new URL(/^www\./i.test(u) ? `https://${u}` : u).href];
    } catch {
      return [];
    }
  }));
  // In a link, as a bare domain, or after an email address's @.
  const trustedHosts = new Set([
    ...[...trustedLinks].map((k) => hostOf(k)),
    ...[...trustedText.replace(URL_RE, " ").matchAll(EMAIL_RE)].map((m) => hostOf(m[0].split("@")[1]!)),
    ...[...trustedText.replace(URL_RE, " ").replace(EMAIL_RE, " ").matchAll(DOMAIN_RE)].map((m) => hostOf(m[0])),
  ]);
  const trustedEmails = new Set([...trustedText.matchAll(EMAIL_RE)].map((m) => m[0].toLowerCase()));
  const trustedPhones = new Set([...trustedText.matchAll(PHONE_RE)].map((m) => digits(m[0])).filter((d) => d.length >= 9));
  const briefFigures = new Set([...`${sources.brief}\n${sources.facts}`.matchAll(/\d[\d,]*(?:\.\d+)?/g)].map((m) => bareFigure(m[0])));

  // Each speaker's consecutive lines read as one run, as a quote is found.
  const customer = new Map<string, string>();
  // Never in a draft, whoever wrote them in.
  for (const t of sources.notAgreed ?? []) for (const g of grams(t.text)) customer.set(g, t.who);
  // Words written outside the company (a saved idea) are a customer's too.
  for (const t of sources.outside ?? []) for (const g of grams(t.text)) customer.set(g, t.who);
  for (const m of sources.material) {
    if (m.material.kind !== "page" || m.material.outside_words) for (const g of grams(m.material.summary.join(" "))) customer.set(g, `the summary of ${m.material.title}`);
    if (m.material.kind === "mention") {
      for (const g of grams(m.lines.map((l) => l.text).join(" "))) customer.set(g, MENTION_WHO);
      continue;
    }
    if (m.material.kind === "page") {
      if (m.material.outside_words) for (const g of grams(m.lines.map((l) => l.text).join(" "))) customer.set(g, `a page holding words from outside the company (${m.material.title})`);
      continue;
    }
    const sideOf = new Map(m.material.speakers.map((s) => [s.id, s]));
    let run = "";
    let speaker: string | undefined;
    const flush = () => {
      const who = speaker ? sideOf.get(speaker) : undefined;
      if (run && (!who || who.side !== "ours")) for (const g of grams(run)) customer.set(g, who?.name ?? "a speaker the call or meeting could not name");
    };
    for (const line of m.lines) {
      if (line.speaker !== speaker) {
        flush();
        run = "";
        speaker = line.speaker;
      }
      run = run ? `${run} ${line.text}` : line.text;
    }
    flush();
  }

  // A marked author is named only in its quote block, which the guard writes and never screens, and Forget takes whole.
  const named = opts.authors === false ? null : namesMatcher(sources.material.flatMap((m) => (m.material.kind === "mention" ? (m.material.heard?.names ?? []) : [])));

  const state = { hidden: false };
  const why = (sentence: string): Cut | null => {
    if (SECRET_RE.test(sentence)) return { kind: "secret", sentence };
    for (const m of sentence.matchAll(URL_RE)) {
      const key = linkKey(trimUrl(m[0]));
      if (!key || !trustedLinks.has(key)) return { kind: "address", sentence };
    }
    for (const m of sentence.matchAll(EMAIL_RE)) if (!trustedEmails.has(m[0].toLowerCase())) return { kind: "email", sentence };
    for (const m of sentence.replace(URL_RE, " ").replace(EMAIL_RE, " ").matchAll(DOMAIN_RE)) if (!trustedHosts.has(hostOf(trimUrl(m[0])))) return { kind: "address", sentence };
    for (const m of sentence.matchAll(PHONE_RE)) {
      const d = digits(m[0]);
      if (d.length >= 9 && !trustedPhones.has(d)) return { kind: "phone", sentence };
    }
    for (const m of sentence.matchAll(PRICE_RE)) if (!briefFigures.has(bareFigure(m[0]))) return { kind: "offer", sentence };
    if (opts.signIn && CODE_RE.test(sentence)) return { kind: "code", sentence };
    if (opts.signIn) for (const m of sentence.matchAll(SIGNIN_RE)) if (!briefSignIn.has(m[0].toLowerCase().replace(/\s+/g, ""))) return { kind: "signin", sentence };
    return null;
  };

  return {
    get hidden() {
      return state.hidden;
    },
    text(text: string) {
      const { kept, cuts } = this.parts([text]);
      return { kept: kept[0]!, cuts };
    },
    parts(texts: readonly string[]) {
      const sentences = texts.map((text) => {
        const cleaned = clean(text);
        if (cleaned !== text) state.hidden = true;
        // Only {first_name} is a merge field, and a post or a page has none.
        return (merge ? cleaned.replace(/\{(?!first_name\})([^{}]{1,40})\}/g, "[$1]") : cleaned.replace(/\{([^{}]{1,40})\}/g, "[$1]")).split(/(?<=[.!?])\s+/);
      });
      // A customer's run is matched over the whole block, and every sentence holding a word of the run goes.
      const stream = sentences.flatMap((part, p) => part.flatMap((sentence, s) => words(sentence).map((w) => ({ w, at: `${p}:${s}` }))));
      const theirs = new Map<string, string>();
      for (let i = 0; i + RUN <= stream.length; i++) {
        const run = stream.slice(i, i + RUN);
        const who = customer.get(run.map((x) => x.w).join(" "));
        if (who) for (const x of run) if (!theirs.has(x.at)) theirs.set(x.at, who);
      }
      const cuts: Cut[] = [];
      const cut: boolean[] = [];
      const kept = sentences.map((part, p) => {
        const passing = part.filter((sentence, s) => {
          const who = theirs.get(`${p}:${s}`);
          const c: Cut | null = who ? { kind: "customer", sentence, who } : named?.test(sentence) ? { kind: "customer", sentence, who: MENTION_NAMED } : why(sentence);
          if (c) cuts.push(c);
          return !c;
        });
        cut.push(passing.length < part.filter((x) => x.trim()).length);
        return passing.join(" ").trim();
      });
      return { kept, cut, cuts };
    },
    link(href: string) {
      if (/^mailto:/i.test(href)) return trustedEmails.has(href.slice(7).split("?")[0]!.toLowerCase()) ? href : null;
      if (/^tel:/i.test(href)) return trustedPhones.has(digits(href)) ? href : null;
      const key = linkKey(href);
      if (key === null || !/^https:\/\//i.test(href) || !trustedLinks.has(key)) return null;
      const u = new URL(href);
      return trustedWhole.has(u.href) ? u.href : `${u.origin}${u.pathname}`;
    },
  };
}

/** The tag only is taken out, never the sentence. Both lists are lower case. */
export function screenTags(text: string, allowed: { hashtags: readonly string[]; mentions: readonly string[] }): { kept: string; hashtags: string[]; mentions: string[] } {
  const hashtags: string[] = [];
  const mentions: string[] = [];
  const tags = new Set(allowed.hashtags.map((t) => t.toLowerCase()));
  const names = new Set(allowed.mentions.map((t) => t.toLowerCase()));
  let kept = text.replace(/(^|[^\p{L}\p{N}_&])(#[\p{L}\p{N}_]{1,60})/gu, (all, before: string, tag: string) => {
    if (tags.has(tag.toLowerCase())) return all;
    if (!hashtags.includes(tag)) hashtags.push(tag);
    return before;
  });
  kept = kept.replace(/(^|[^\p{L}\p{N}_.])(@[A-Za-z0-9_.-]{1,60}(?:@[A-Za-z0-9.-]+\.[A-Za-z]{2,})?)/gu, (all, before: string, raw: string) => {
    const name = raw.replace(/[.]+$/, "");
    if (names.has(name.toLowerCase())) return all;
    if (!mentions.includes(name)) mentions.push(name);
    return `${before}${raw.slice(name.length)}`;
  });
  kept = kept
    .split("\n")
    .map((l) => l.replace(/[ \t]{2,}/g, " ").replace(/\s+([.,;:!?])/g, "$1").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { kept, hashtags, mentions };
}
