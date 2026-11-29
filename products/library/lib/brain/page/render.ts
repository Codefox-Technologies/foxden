/**
 * An overview page's text (H6): what the brain writes, line by line, and how it lands
 * on a page a person may have changed. Pure, so a test reads the page.
 *
 * - **Sections from the template.** The organisation's template keyed `overview` (the starter "Overview",
 *   lib/templates/starters.ts) gives the page its front matter, its opening lines and the heading of each of its seven
 *   sections, in order; a section the template lacks takes the starter's heading. An organisation renames, rewords or
 *   reorders headings there, never in code. The page keeps the headings it was first written with: a later run finds
 *   each section by the heading the brain last wrote for it.
 * - **Every line cites, and the page says when.** A claim ends with a numbered marker per source, `[1][2]`, each a
 *   link to the exact version it rests on (`[\[1\]](/p/<id>/cited?v=N)`, the briefing's address, lib/brain/brief/
 *   render.ts), so a line still resolves to its version and forgetting a call still finds it by that link
 *   (lib/brain/listen/scrub.ts). The sources are listed once, under Sources, each with its number, its title, its
 *   version and its dates; a page keeps its number for as long as a line cites it. The day is said once, in the status
 *   line: when the page was last checked and, where that was another day, when the sources were last read. A timeline
 *   line links its page. A claim with no source is never written.
 * - **The form earlier** ended each claim `(from [Title, vN](/p/<id>/cited?v=N); ...; checked <day>)`.
 *   Every reader here still reads it (`claimOf`, `withoutDays`, the owner rule, which goes by a line's whole text);
 *   `isLegacyLine` finds the brain's lines still in it, and ./keep.ts then writes the page's own lines again once.
 * - **Whose a line is.** A line is the brain's when the first version that holds it was written by the brain's agent,
 *   as scrub.ts decides it; a line of the template (a placeholder) counts as the brain's to replace; every other line is
 *   a person's and is never changed, moved out of its section or removed.
 * - **What is written and what is proposed.** The first time, every section is written. After that the brain rewrites
 *   its own lines of the opening status, "Where it stands", the timeline and the sources; for the four sections between,
 *   what a newer source adds or corrects is a proposal for a person to accept (`proposed`), never a write.
 * - **Delivery, once a deal is won** (H12). The seven sections are the template's first seven headings, by position,
 *   so a section that is there only once a deal is won cannot sit among them without moving every later heading of
 *   every organisation's template. It is an eighth: its heading the template's eighth where it has one, else the
 *   starter's ("Delivery"), added after the others the first time the space has a won deal, and from then on found by
 *   that heading or by the brain's own won lines in it. Its lines are the brain's, facts without AI, rewritten like the
 *   timeline's; a person's lines there stay. One a person removed after the brain started it is left removed.
 */
import { formatDate } from "@codefox/shared/format";
import { STARTER_TEMPLATES } from "@/lib/templates/starters";
import { PURGED } from "@/lib/write/purge";
import { OVERVIEW_KEY } from "./key";
import type { Cite } from "../brief/assemble";
import { citeHref, label, liveBriefingHref, plain } from "../brief/render";

/** The sections, in the template's order: 1 where it stands, 2 people, 3 asked, 4 proposed, 5 open, 6 timeline, 7 sources. */
export const SECTIONS = ["stands", "people", "asked", "proposed", "open", "timeline", "sources"] as const;
export type Section = (typeof SECTIONS)[number];
/** The sections the brain writes the first time only; afterwards it proposes. */
export const PROPOSED_SECTIONS: readonly Section[] = ["people", "asked", "proposed", "open"];

export interface OverviewTemplate {
  front: string;
  intro: string[];
  /** A heading per section, in `SECTIONS` order. */
  headings: string[];
  /**
   * The Delivery section's heading (H12): the template's eighth where that is the starter's Delivery section (it holds
   * the starter's line), renamed; else the starter's. Never one of the seven: null where the seven hold it already.
   */
  delivery: string | null;
  /** Every line the template holds (by `lineBody`): placeholders the brain may replace, and the opening it keeps. */
  lines: Set<string>;
  /** The word each person's line starts with, the template's own (its People lines, in order), else the starter's. */
  roles: Roles;
}

export type Roles = Record<PersonClaim["role"], string>;

export interface Parsed {
  front: string;
  intro: string[];
  sections: Array<{ heading: string; lines: string[] }>;
}

/** A line's text after its list marker. */
export const lineBody = (raw: string): string => raw.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, "").trim();
const fold = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();
const isList = (raw: string) => /^\s*(?:[-*+]|\d+[.)])\s+/.test(raw);

/** A numbered marker as the page writes it: `[\[n\]](/p/<id>/cited?v=N)`, read with or without the editor's escapes. */
const MARKER = /\[\\?\[(\d+)\\?\]\]\(\/p\/([^/)?\s]+)(?:\/cited)?\?v=(\d+)\)/g;
/** A line's markers at its end (linked, or bare as a reader or a model copies them), and a day after them. */
const MARKS_TAIL = /(?:\s*(?:\[\\?\[\d+\\?\]\]\([^)\s]*\)|\\?\[\d+\\?\]))+(?:\s*\(checked [^()]*\))?\s*$/;
/** The form earlier: `... (from [Title, vN](/p/...); checked <day>)`. */
const LEGACY_TAIL = / \(from .*; checked \d{1,2} [A-Z][a-z]+ \d{4}\)$/;

/** Whether a line is a claim in the form earlier, citing a page by its whole title. */
export const isLegacyLine = (body: string): boolean => LEGACY_TAIL.test(body) && body.includes("](/p/");

/**
 * What a line claims, without its citation and checked day: how a claim already on the page, or turned down, is
 * recognised. Reads both forms: numbered markers at the line's end, and the older `(from ...; checked <day>)`.
 */
export function claimOf(raw: string): string {
  const body = lineBody(raw);
  const at = body.lastIndexOf(" (from ");
  return fold((at >= 0 ? body.slice(0, at) : body).replace(MARKS_TAIL, ""));
}

/** A citation's marker: its number, linked to the exact version. */
export const marker = (n: number, c: Pick<Cite, "pageId" | "kind" | "version">): string => `[\\[${n}\\]](${citeHref(c)})`;

export interface Numbered {
  pageId: string;
  version: number;
}

/**
 * The numbers a page's text already gives its sources: each marker and each numbered source line, the first use of a
 * number winning. `skip` leaves out one section by its heading (Sources itself, when asking what the lines cite).
 */
export function numbersOn(markdown: string, skip: string | null = null): Map<number, Numbered> {
  const out = new Map<number, Numbered>();
  const p = parsePage(markdown);
  for (const lines of [p.intro, ...p.sections.filter((x) => x.heading !== skip).map((x) => x.lines)]) {
    for (const raw of lines) {
      for (const m of raw.matchAll(MARKER)) if (!out.has(Number(m[1]))) out.set(Number(m[1]), { pageId: m[2]!, version: Number(m[3]) });
      const listed = /^\\?\[(\d+)\\?\] \[[^\]]*\]\(\/p\/([^/)?\s]+)(?:\/cited)?\?v=(\d+)\)/.exec(lineBody(raw));
      if (listed && !out.has(Number(listed[1]))) out.set(Number(listed[1]), { pageId: listed[2]!, version: Number(listed[3]) });
    }
  }
  return out;
}

export function parsePage(markdown: string): Parsed {
  const text = markdown.replace(/\r\n?/g, "\n");
  const front = /^---\n[\s\S]*?\n---\n/.exec(text)?.[0] ?? "";
  const intro: string[] = [];
  const sections: Parsed["sections"] = [];
  for (const line of text.slice(front.length).split("\n")) {
    const heading = /^##\s+(.+?)\s*$/.exec(line);
    if (heading) sections.push({ heading: heading[1]!, lines: [] });
    else (sections.at(-1)?.lines ?? intro).push(line);
  }
  return { front, intro, sections };
}

/** Blank lines at either end dropped, and runs of them made one. */
function tidy(lines: string[]): string[] {
  const out: string[] = [];
  for (const l of lines) {
    if (!l.trim() && (!out.length || !out.at(-1)!.trim())) continue;
    out.push(l.trim() ? l : "");
  }
  while (out.length && !out.at(-1)!.trim()) out.pop();
  return out;
}

export function writeParsed(p: Parsed): string {
  const parts = [tidy(p.intro).join("\n"), ...p.sections.map((s) => `## ${s.heading}\n\n${tidy(s.lines).join("\n")}`.trimEnd())].filter(Boolean);
  return `${p.front}${p.front ? "\n" : ""}${parts.join("\n\n")}\n`;
}

const STARTER = STARTER_TEMPLATES.find((t) => t.key === OVERVIEW_KEY)!.markdown;

/**
 * Delivery's heading (H12 review 4). An eighth section of an organisation's template is taken for it only where it is
 * the starter's Delivery section, its line kept and its heading the organisation's: a template made before Delivery
 * existed may have an eighth section of its own, which is never taken for it. Never one of the seven.
 */
function deliveryHeading(own: Parsed, headings: string[], starter: Parsed["sections"][number]): string | null {
  const starterLines = new Set(starter.lines.filter((l) => l.trim()).map(lineBody));
  const eighth = own.sections[SECTIONS.length];
  const declared = eighth && eighth.lines.some((l) => starterLines.has(lineBody(l))) ? eighth.heading : starter.heading;
  if (!headings.includes(declared)) return declared;
  return headings.includes(starter.heading) ? null : starter.heading;
}

/** The template the page starts from: the organisation's (`markdown`), with the starter's heading for any section it lacks. */
export function readTemplate(markdown: string | null): OverviewTemplate {
  const starter = parsePage(STARTER);
  const own = markdown ? parsePage(markdown) : starter;
  const lines = new Set<string>();
  for (const p of [starter, own]) for (const l of [...p.intro, ...p.sections.flatMap((s) => s.lines)]) if (l.trim()) lines.add(lineBody(l));
  const headings = SECTIONS.map((_, i) => own.sections[i]?.heading ?? starter.sections[i]!.heading);
  // The word before each person: the People section's own lines, in the starter's order (decides, champions, anyone else).
  const words = (p: Parsed) => (p.sections[1]?.lines ?? []).flatMap((l) => (isList(l) ? [/^([^:`[\]]{2,40}):\s/.exec(lineBody(l))?.[1]?.trim()].filter((x): x is string => !!x) : []));
  const [mine, theirs] = [words(own), words(starter)];
  const role = (i: number) => (mine.length === 3 ? mine[i]! : theirs[i]!);
  return {
    roles: { decides: role(0), champions: role(1), other: role(2) },
    front: own.front || starter.front,
    intro: tidy(own.intro),
    headings,
    delivery: deliveryHeading(own, headings, starter.sections[SECTIONS.length]!),
    lines,
  };
}

export interface Claim {
  text: string;
  cites: Cite[];
}

export interface PersonClaim extends Claim {
  role: "decides" | "champions" | "other";
  /** The person's name, once. Their job title and their organisation are `title` and `company` ("" where no page says); `text` is the note. */
  name: string;
  title: string;
  company: string;
  /** `[[Title]]` or `[[Title|as written]]` where a page answers to the name (lib/links/mentions.ts' `linkFor`), else null. */
  link: string | null;
}

/** What the model wrote for sections 1 to 5, each claim citing pages the payload carried; `replaces` names a line it corrects. */
export interface AiSections {
  stands: Claim[];
  people: Array<PersonClaim & { replaces: string | null }>;
  asked: Array<Claim & { replaces: string | null }>;
  proposed: Array<Claim & { replaces: string | null }>;
  open: Array<Claim & { replaces: string | null }>;
}

export interface TimelineLine {
  at: Date;
  what: "call" | "sent";
  how?: "room" | "email" | "link" | "outside";
  cite: Cite;
}

export interface SourceLine {
  cite: Cite;
  why: Array<{ what: "call" | "sent" | "changed"; at: Date }>;
  /** One of the newest calls, sends or changes: listed whether or not a line cites it. A page read only on a broad first run is listed once cited. */
  recent: boolean;
}

export interface Stage {
  deal: { id: string; title: string };
  stage: string | null;
  status: "open" | "won" | "lost";
}

/** A won deal, for the Delivery section (H12): the day Fennec says it was won, or null where nothing says. */
export interface Won {
  deal: { id: string; title: string };
  wonAt: Date | null;
}

/** How each of the brain's Delivery lines starts (`lineWords`' `won`). */
export const WON_PREFIX = "Won in Fennec";

/**
 * The brain's own won line and deal line, by their whole shape (H12 review 3): the words and then the deal's link as
 * its source, which no claim can hold (a model's text is written with its brackets taken out, `plain`). How a won
 * line's section is found again, how a run knows it started Delivery, and which line of "Where it stands" is the deal's.
 */
const WON_LINE = /^Won in Fennec(?: on [^()[\]]+)? \(from \[\[fennec:deal\/[^\]|]+\|/;
const DEAL_LINE = /^(?:Stage in Fennec: [^[\]]* \(from \[\[fennec:deal\/[^\]|]+\||The deal in Fennec: \[\[fennec:deal\/[^\]|]+\]\])/;
export const isWonLine = (body: string): boolean => WON_LINE.test(body);
export const isDealLine = (body: string): boolean => DEAL_LINE.test(body);
/** The deal a won line names. */
export const wonDeal = (body: string): string | null => (isWonLine(body) ? (/\[\[fennec:deal\/([^\]|]+)\|/.exec(body)?.[1] ?? null) : null);

const SENT_HOW = { room: "in a room", email: "by email", link: "by link", outside: "another way" } as const;

export const EMPTY = "Nothing yet.";
/** The timeline with no call and nothing sent: said in plain words, with the one dated fact Library holds, the day the space's first page was added. */
export const NO_TIMELINE = (firstPage: string | null) => `No call or sent document yet.${firstPage ? ` The first page was added to this space on ${firstPage}.` : ""}`;
const NOT_YET_PREFIX = "Not written yet:";
export const NOT_YET = (why: string) => `${NOT_YET_PREFIX} ${why}`;
export const STATUS_PREFIX = "Kept by the brain";
/**
 * The starter's opening sentence earlier, which said each line names its day: a page (or an organisation's
 * template) that still holds it word for word gets the starter's sentence of today in its place. Any other opening
 * line, an organisation's own above all, stays.
 */
const OLD_OPENING = "Where things stand with them, on one page. Each line names the source it comes from and the day it was last checked; a line with no source is not written.";

/** A line that holds no claim: the template's, "Nothing yet." or "Not written yet: ...". A proposal that adds to a section replaces them. */
export const isPlaceholder = (template: OverviewTemplate, body: string): boolean => template.lines.has(body) || body === EMPTY || body.startsWith(NOT_YET_PREFIX);
/** A line that says the section was never written: the template's, or "Not written yet: ..." (the model did not answer). */
const isUnwritten = (template: OverviewTemplate, body: string): boolean => template.lines.has(body) || body.startsWith(NOT_YET_PREFIX);

/**
 * A page's text without the days the brain stamps on it (`checked <day>`, `read <day>`, `last checked <day>`): what two
 * runs' texts are compared by, so a page whose only change would be the day files nothing.
 */
export const withoutDays = (markdown: string): string => markdown.replace(/\b(checked|read) \d{1,2} [A-Z][a-z]+ \d{4}\b/g, "$1");

/** A dash used as punctuation becomes a comma (the house style has none), a dash in a range a hyphen. */
const noDashes = (s: string) => s.replace(/\s+[\u2012-\u2015]\s+|\u2014/g, ", ").replace(/[\u2012-\u2015]/g, "-");
/** Outside text (a model's, a stage's) as part of one line: no link, markup or angle bracket of its own. */
const safe = (s: string, max: number) => plain(noDashes(s).replace(/[<>|]/g, " "), max);
/** A title as a line links it: cut, so a long one does not bury the line. */
const titled = (c: Cite) => {
  const t = label(c.title);
  const text = `${t.length > 90 ? `${t.slice(0, 89).trimEnd()}…` : t}, v${c.version}`;
  return c.linked ? `[${text}](${citeHref(c)})` : text;
};
/** The days a status line says: when the page was last checked, and when the sources were last read where it says another day. */
export function statusDays(body: string): { checked: string; read: string } | null {
  const m = /last checked (\d{1,2} [A-Z][a-z]+ \d{4})(?:; the sources were last read (\d{1,2} [A-Z][a-z]+ \d{4}))?/.exec(body);
  return m ? { checked: m[1]!, read: m[2] ?? m[1]! } : null;
}

/**
 * The lines, as written on `day`. `number` gives each cited page its number on this page (./keep.ts keeps a page's
 * number from run to run); `roles` are the template's words for who a person is.
 */
export function lineWords(day: string, o: { number?: (c: Cite) => number; roles?: Roles } = {}) {
  const number = o.number ?? (() => 0);
  const roles = o.roles ?? readTemplate(null).roles;
  const marks = (cites: Cite[]) =>
    ` ${cites
      .map((c) => [number(c), c] as const)
      .sort((a, b) => a[0] - b[0])
      .map(([n, c]) => marker(n, c))
      .join("")}`;
  return {
    /** `read`: the day the model last read the sources, where that is not today (it did not answer, or was not asked). */
    status: (read: string | null = null) =>
      `${STATUS_PREFIX}, last checked ${day}${read && read !== day ? `; the sources were last read ${read}` : ""}.`,
    claim: (c: Claim) => `- ${safe(c.text, 400)}${marks(c.cites)}`,
    person: (p: PersonClaim) =>
      `- ${roles[p.role]}: ${[p.link ?? safe(p.name, 80), safe(p.title, 100), safe(p.company, 100)].filter(Boolean).join(", ")}${p.text ? `; ${safe(p.text, 200)}` : ""}${marks(p.cites)}`,
    // Their words: a dash stays a hyphen, the least change to a quote.
    asked: (c: Claim) => `- "${plain(c.text.replace(/[\u2012-\u2015]/g, "-").replace(/[<>|]/g, " "), 300).replace(/"/g, "'")}"${marks(c.cites)}`,
    // Another product's fact keeps its own day: while Fennec does not answer, the line stays as it was last checked.
    stage: (s: Stage) =>
      `- Stage in Fennec: ${s.stage ? safe(s.stage, 120) : "not set"}${s.status === "open" ? "" : ` (${s.status})`} (from [[fennec:deal/${s.deal.id}|${label(s.deal.title).replace(/\|/g, " ")}]]; checked ${day})`,
    won: (d: Won, timeZone: string) =>
      `- ${WON_PREFIX}${d.wonAt ? ` on ${formatDate(d.wonAt, { timeZone })}` : ""} (from [[fennec:deal/${d.deal.id}|${label(d.deal.title).replace(/\|/g, " ")}]]; checked ${day})`,
    // Without the stage shown (the part's `showStage`, off unless a person turns it on): the reference alone, which a
    // reader opens in Fennec where Fennec lets them.
    deal: (dealId: string) => `- The deal in Fennec: [[fennec:deal/${dealId}]] (checked ${day})`,
    timeline: (t: TimelineLine, timeZone: string) =>
      t.what === "call" ? `- ${formatDate(t.at, { timeZone })}: a call, ${titled(t.cite)}` : `- ${formatDate(t.at, { timeZone })}: ${titled(t.cite)} sent ${SENT_HOW[t.how ?? "outside"]}`,
    // A source is its number, its link and what it is, dated by its own record (the call, the send, the change), so the
    // list reads the same while nothing changes.
    source: (s: Pick<SourceLine, "cite" | "why">, n: number, timeZone: string) =>
      `- [${n}] ${titled(s.cite)}${s.why.length ? `: ${s.why.map((w) => `${w.what === "call" ? "the call of" : w.what} ${formatDate(w.at, { timeZone })}`).join(", ")}` : ""}`,
    /** A number a line still cites whose page is no longer one every reader of the space reads: never its title. */
    gone: (n: number) => `- [${n}] A page that is no longer among this space's open pages.`,
    rooms: (slug: string) => `Room visits and signatures are shown to the people who may see this space's rooms, in [the live briefing](${liveBriefingHref(slug)}).`,
  };
}

/** The brain's new lines for each section, as this run would write them; null leaves a section as it is. */
export type SectionLines = Partial<Record<Section, string[] | null>>;
/** What a later run proposes in sections 2 to 5: each line, and the line it corrects where it does. */
export type SectionProposals = Partial<Record<Section, Array<{ line: string; replaces: string | null }>>>;

/** Whose a line is: the brain's (its own or the template's, to replace), or a person's (never touched). */
export type Owner = (raw: string) => "brain" | "person";

/** The section's lines with the brain's replaced by `next`; a person's stay, in their order, after them. */
function rewrite(lines: string[], next: string[], owner: Owner): string[] {
  const kept = tidy(lines.filter((l) => !l.trim() || owner(l) === "person"));
  return kept.length ? [...next, "", ...kept] : next;
}

/** The section with each proposal made: a brain line it corrects replaced, anything new added after the rest. */
function propose(lines: string[], items: Array<{ line: string; replaces: string | null }>, owner: Owner, declined: ReadonlySet<string>, placeholder: (raw: string) => boolean): string[] {
  const out = [...lines];
  const have = new Set(out.filter((l) => l.trim()).map(claimOf));
  const added: string[] = [];
  for (const item of items) {
    const claim = claimOf(item.line);
    if (have.has(claim) || declined.has(claim)) continue;
    have.add(claim);
    if (item.replaces) {
      const wanted = claimOf(item.replaces);
      const at = out.findIndex((l) => l.trim() && claimOf(l) === wanted);
      // Only a line of the brain's is corrected; beside a person's, the new line is added and theirs stays.
      if (at >= 0 && owner(out[at]!) === "brain") {
        out[at] = item.line;
        continue;
      }
    }
    added.push(item.line);
  }
  if (!added.length) return out;
  const kept = tidy(out.filter((l) => !(l.trim() && owner(l) === "brain" && placeholder(l))));
  return kept.length ? [...kept, ...(isList(kept.at(-1)!) ? [] : [""]), ...added] : added;
}

export interface Composed {
  /** What the brain writes as a version, where it may. */
  direct: string;
  /** `direct` with what it proposes made too: the proposal's text, where it differs. */
  proposed: string;
  /** Sections not found on the page (a person renamed or removed their heading): left as they are. */
  missing: Array<Section | "delivery">;
}

/**
 * The Delivery section this run would write (H12): `lines` null leaves it as it is; `heading` the template's (null: none
 * can be used); `startedUnder` the heading of the section the brain first wrote a won line in on this page, if it ever
 * did, so a section not found now is one a person removed, never added again; `start` says a section may be added at
 * all (the moment is on), where none is there yet.
 */
export interface DeliveryInput {
  heading: string | null;
  lines: string[] | null;
  startedUnder: string | null;
  start: boolean;
}

/**
 * The page as this run leaves it. `latest` is the page's text now (null for a new page); `headings` the brain's last
 * written headings (else the template's); `first` whether the brain has written the page before.
 */
export function composeOverview(input: {
  latest: string | null;
  template: OverviewTemplate;
  headings: string[] | null;
  first: boolean;
  front: string;
  status: string;
  lines: SectionLines;
  proposals: SectionProposals;
  owner: Owner;
  declined: ReadonlySet<string>;
  delivery?: DeliveryInput;
  /**
   * The deal's line for "Where it stands" (none, or one), facts without AI (H12): where the run writes no other line
   * there (the model did not answer, or had nothing new to read), it still takes the place of the brain's own deal line,
   * so the stage on the page is Fennec's now whatever else the run writes.
   */
  deal?: string[];
}): Composed {
  const headings = input.headings ?? input.template.headings;
  const page: Parsed = input.latest ? parsePage(input.latest) : { front: input.front, intro: [...input.template.intro], sections: headings.map((heading) => ({ heading, lines: [] })) };
  const placeholder = (raw: string) => isPlaceholder(input.template, lineBody(raw));
  const opening = parsePage(STARTER).intro.find((l) => l.trim());
  page.intro = page.intro.map((l) => (opening && l.trim() === OLD_OPENING ? opening : l));
  // The brain's own status line, at the end of the opening; every other opening line stays.
  page.intro = [...tidy(page.intro.filter((l) => !(l.trim() && lineBody(l).startsWith(STATUS_PREFIX) && input.owner(l) === "brain"))), "", input.status];
  const missing: Composed["missing"] = [];
  const at = (s: Section) => {
    const heading = headings[SECTIONS.indexOf(s)]!;
    let found = page.sections.find((x) => x.heading === heading);
    // A first write on a page started from a template (a person's copy) adds a section its copy lacks.
    if (!found && input.first) page.sections.push((found = { heading, lines: [] }));
    if (!found) missing.push(s);
    return found ?? null;
  };
  for (const s of SECTIONS) {
    const next = input.lines[s];
    if (!next) continue;
    const section = at(s);
    if (section) section.lines = rewrite(section.lines, next, input.owner);
  }
  // The deal's line follows Fennec on every run (H12), even where "Where it stands" is not written afresh.
  if (input.deal && !input.lines.stands && !input.first) {
    const section = at("stands");
    if (section) {
      const isDeal = (l: string) => !!l.trim() && input.owner(l) === "brain" && isDealLine(lineBody(l));
      const was = section.lines.findIndex(isDeal);
      const kept = section.lines.filter((l) => !isDeal(l) && !(input.deal!.length && l.trim() && input.owner(l) === "brain" && lineBody(l) === EMPTY));
      const pos = was < 0 ? 0 : section.lines.slice(0, was).filter((l) => kept.includes(l)).length;
      section.lines = [...kept.slice(0, pos), ...input.deal, ...kept.slice(pos)];
    }
  }
  // Delivery (H12): only a section the brain started (one holding its won line, whatever a person renamed it, or the
  // one it started under), or, never started, the template's own untouched copy of it; added after the rest the first
  // time there is a won deal, never once a person removed it, and never beside a person's own section of that name.
  const d = input.delivery;
  if (d?.lines) {
    // Never one of the seven: Delivery is found only among the sections after them (H12 review 3).
    const seven = new Set([...headings, ...input.template.headings]);
    const others = page.sections.filter((x) => !seven.has(x.heading));
    const ownWon = (l: string) => !!l.trim() && input.owner(l) === "brain" && isWonLine(lineBody(l));
    const untouched = (x: Parsed["sections"][number]) => x.lines.some((l) => l.trim()) && x.lines.every((l) => !l.trim() || input.template.lines.has(lineBody(l)));
    // The template's copy is filled only with a won line to write: with none, a section the brain never started is
    // left exactly as it is, so a later win still finds it untouched (second review).
    const section =
      others.find((x) => x.lines.some(ownWon)) ??
      (d.startedUnder ? others.find((x) => x.heading === d.startedUnder) : d.heading && d.lines.length ? others.find((x) => x.heading === d.heading && untouched(x)) : undefined) ??
      null;
    if (section) section.lines = rewrite(section.lines, d.lines.length ? d.lines : [EMPTY], input.owner);
    else if (d.startedUnder) missing.push("delivery");
    else if (d.lines.length && d.start && d.heading) {
      if (others.some((x) => x.heading === d.heading)) missing.push("delivery");
      else page.sections.push({ heading: d.heading, lines: d.lines });
    }
  }
  // A middle section never written (it holds a template line or "Not written yet", and nothing else but blank lines)
  // is written directly once the model answers (`proposals[s]` given, if empty), as the first time. Any other line,
  // the brain's or a person's (a proposal they accepted, a line they wrote), or a section a person emptied, means
  // the section was written: what is new there is proposed.
  const unwritten = new Set<Section>();
  for (const s of PROPOSED_SECTIONS) {
    const items = input.proposals[s];
    const section = items && !input.lines[s] ? at(s) : null;
    const said = section?.lines.filter((l) => l.trim()) ?? [];
    if (!section || !said.length || !said.every((l) => isUnwritten(input.template, lineBody(l)))) continue;
    unwritten.add(s);
    const kept = items!.filter((i) => !input.declined.has(claimOf(i.line))).map((i) => i.line);
    section.lines = rewrite(section.lines, kept.length ? kept : [EMPTY], input.owner);
  }
  // Debris of a purge (a line the brain wrote that a forgotten call took): never a claim, dropped wherever it is.
  for (const section of page.sections) section.lines = section.lines.filter((l) => !(l.includes(PURGED) && input.owner(l) === "brain"));
  const direct = writeParsed(page);
  for (const s of PROPOSED_SECTIONS) {
    const items = input.proposals[s];
    if (!items?.length || unwritten.has(s)) continue;
    const section = at(s);
    if (section) section.lines = propose(section.lines, items, input.owner, input.declined, placeholder);
  }
  return { direct, proposed: writeParsed(page), missing: [...new Set(missing)] };
}

/** The shape asked for: every field required (`replaces` is "" for none), as strict schemas want. */
const item = (extra: Record<string, unknown> = {}) => ({
  type: "object",
  properties: { text: { type: "string" }, pages: { type: "array", items: { type: "string" } }, replaces: { type: "string" }, ...extra },
  required: ["text", "pages", "replaces", ...Object.keys(extra)],
  additionalProperties: false,
});

export const OVERVIEW_SCHEMA = {
  name: "overview_sections",
  schema: {
    type: "object",
    properties: {
      stands: { type: "array", maxItems: 3, items: { type: "object", properties: { text: { type: "string" }, pages: { type: "array", items: { type: "string" } } }, required: ["text", "pages"], additionalProperties: false } },
      people: {
        type: "array",
        maxItems: 12,
        items: item({ name: { type: "string" }, title: { type: "string" }, company: { type: "string" }, email: { type: "string" }, role: { type: "string", enum: ["decides", "champions", "other"] } }),
      },
      asked: { type: "array", maxItems: 10, items: item() },
      proposed: { type: "array", maxItems: 8, items: item() },
      open: { type: "array", maxItems: 8, items: item() },
    },
    required: ["stands", "people", "asked", "proposed", "open"],
    additionalProperties: false,
  },
};

/**
 * What kind of source a page is, where Library knows (./assemble.ts): `call`, a call's notes, a record of what was
 * said; `sent`, a version that was sent to them; `outside`, text that came from outside the organisation (a document,
 * an email); `plan`, our own preparation (a plan, a script, a call sheet), which says what we intend, never what
 * happened; `file`, an uploaded file, and `page`, any other page, where only the text says.
 */
export type SourceIs = "call" | "sent" | "outside" | "plan" | "file" | "page";

/** A page the payload carried, as a claim may cite it. */
export interface Readable {
  pageId: string;
  title: string;
  kind: Cite["kind"];
  version: number;
  text: string;
  /** What kind of source it is; a page with none said is `page`. */
  is?: SourceIs;
}

/** Who "we" are, for telling our own people from theirs: the organisation's names, its email domain and its people. */
export interface Us {
  names: string[];
  domain: string | null;
  people: Array<{ name: string; email: string }>;
}

/**
 * Why a claim of the model's was left out, counted for the run's log: `uncited`, no page the payload carried;
 * `empty`, nothing said; `ours`, one of our own people listed as theirs; `repeated`, a person named twice;
 * `not-verbatim`, a quote that is in no page it cites word for word; `our-plan`, something "they asked for" found only
 * in our own preparation or in what we sent; `not-sent`, something "we proposed" that no sent version or call record holds.
 */
export const DROP_WORDS = {
  uncited: "citing no page that was read",
  empty: "saying nothing",
  ours: "naming one of our own people as theirs",
  repeated: "naming a person a second time",
  "not-verbatim": "quoting words that are not in the cited page",
  "our-plan": "quoting our own preparation as their ask",
  "not-sent": "resting on no sent version or call record",
} as const;
export type Dropped = Partial<Record<keyof typeof DROP_WORDS, number>>;

/** The counts as one line for the run's log, or null with none. */
export function droppedWords(d: Dropped): string | null {
  const parts = (Object.keys(DROP_WORDS) as Array<keyof typeof DROP_WORDS>).flatMap((k) => (d[k] ? [`${d[k]} ${DROP_WORDS[k]}`] : []));
  return parts.length ? `Left out: ${parts.join("; ")}.` : null;
}

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const quoteFold = (s: string) => s.replace(/[\s\u00a0]+/g, " ").replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/[\u2012-\u2015]/g, "-").trim().toLowerCase();
const nameFold = (s: string) => s.normalize("NFKD").replace(/[^\p{L}\p{N}]+/gu, " ").trim().toLowerCase();
/** The most pages one line cites: a line that rests on everything names nothing. */
const MAX_CITES = 3;

/** Whether a person the model listed is one of ours: their organisation is ours, their address is, or they answer to one of our people's names. */
export function isOurs(p: { name: string; company: string; email: string }, us: Us): boolean {
  const company = nameFold(p.company);
  const ours = us.names.map(nameFold).filter((n) => n.length >= 3);
  if (company && ours.some((n) => company === n || ` ${company} `.includes(` ${n} `))) return true;
  const email = p.email.trim().toLowerCase();
  if (email && (us.people.some((u) => u.email.trim().toLowerCase() === email) || (!!us.domain && email.endsWith(`@${us.domain.toLowerCase()}`)))) return true;
  const name = nameFold(p.name);
  if (!name) return false;
  if (us.people.some((u) => nameFold(u.name) === name)) return true;
  // A first name alone ("Bastian") is ours only where the pages name no other organisation for them.
  return !company && !name.includes(" ") && name.length >= 3 && us.people.some((u) => nameFold(u.name).split(" ")[0] === name);
}

/** A person's title or note without their own name at its start: "Ana Lopez, CFO" under the name Ana Lopez is "CFO". */
function withoutName(text: string, ...lead: string[]): string {
  let out = text.trim();
  for (let again = true; again; ) {
    again = false;
    for (const l of lead.map((x) => x.trim()).filter((x) => x.length >= 2)) {
      if (out.toLowerCase().startsWith(l.toLowerCase()) && !/^[\p{L}\p{N}]/u.test(out.slice(l.length))) {
        out = out.slice(l.length).replace(/^[\s,;:.()\u2012-\u2015-]+/, "");
        again = true;
      }
    }
  }
  return out;
}

/**
 * The model's answer, kept only where each claim cites pages the payload carried (never `exclude`, the overview
 * itself) and says something, with what was left out counted (`dropped`). Null for an answer that is not the shape
 * asked for.
 *
 * - **People are theirs.** One of our own (`isOurs`) is left out; a name is written once, taken off the start of the
 *   title and the note where the model repeated it; a person named twice is kept once.
 * - **Asked is their words, from their side.** A quote only where its words are in a page it cites, word for word, and
 *   that page is not our own preparation (`plan`) or something we sent.
 * - **Proposed is what reached them.** Only where a version that was sent or a call record holds it; cited to those.
 */
export function readAnswer(answer: string, readable: Readable[], exclude: string | null, us: Us = { names: [], domain: null, people: [] }): (AiSections & { dropped: Dropped }) | null {
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(answer) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object" || !SECTIONS.slice(0, 5).every((s) => Array.isArray(raw[s]))) return null;
  const byId = new Map(readable.filter((r) => r.pageId !== exclude).map((r) => [r.pageId, r]));
  const dropped: Dropped = {};
  const drop = (why: keyof typeof DROP_WORDS) => {
    dropped[why] = (dropped[why] ?? 0) + 1;
    return null;
  };
  const cites = (v: unknown): Readable[] =>
    [...new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [])].flatMap((id) => (byId.has(id) ? [byId.get(id)!] : []));
  const cite = (r: Readable): Cite => ({ pageId: r.pageId, title: r.title, kind: r.kind, version: r.version, linked: true });
  const cited = (from: Readable[]) => from.slice(0, MAX_CITES).map(cite);
  const list = <T>(key: Section, max: number, make: (o: Record<string, unknown>, from: Readable[]) => T | null): T[] =>
    (raw[key] as unknown[]).slice(0, max).flatMap((o) => {
      if (!o || typeof o !== "object") return [];
      const from = cites((o as { pages?: unknown }).pages);
      const made = from.length ? make(o as Record<string, unknown>, from) : drop("uncited");
      return made ? [made] : [];
    });
  const replaces = (o: Record<string, unknown>) => str(o.replaces) || null;
  const said = (o: Record<string, unknown>, from: Readable[]) => (str(o.text) ? { text: str(o.text), cites: cited(from), replaces: replaces(o) } : drop("empty"));
  const named = new Set<string>();
  return {
    dropped,
    stands: list("stands", 3, (o, from) => (str(o.text) ? { text: str(o.text), cites: cited(from) } : drop("empty"))),
    people: list("people", 12, (o, from) => {
      const name = str(o.name).replace(/\s+/g, " ");
      if (!name || name.length > 80) return drop("empty");
      const company = withoutName(str(o.company), name);
      if (isOurs({ name, company, email: str(o.email) }, us)) return drop("ours");
      if (named.has(nameFold(name))) return drop("repeated");
      named.add(nameFold(name));
      const title = withoutName(str(o.title), name);
      const role = o.role === "decides" || o.role === "champions" ? o.role : "other";
      return { name, role, title, company, text: withoutName(str(o.text), name, title, company), cites: cited(from), link: null, replaces: replaces(o) };
    }),
    asked: list("asked", 10, (o, from) => {
      const quote = str(o.text);
      // In their words: only a quote one of its pages holds as written (spacing, curly quotes and dashes aside).
      const holders = from.filter((r) => quote.length >= 3 && quoteFold(r.text).includes(quoteFold(quote)));
      if (!holders.length) return drop("not-verbatim");
      const theirs = holders.filter((r) => r.is !== "plan" && r.is !== "sent");
      return theirs.length ? { text: quote, cites: cited(theirs), replaces: replaces(o) } : drop("our-plan");
    }),
    proposed: list("proposed", 8, (o, from) => {
      const reached = from.filter((r) => r.is === "sent" || r.is === "call");
      return reached.length ? said(o, reached) : str(o.text) ? drop("not-sent") : drop("empty");
    }),
    open: list("open", 8, said),
  };
}
