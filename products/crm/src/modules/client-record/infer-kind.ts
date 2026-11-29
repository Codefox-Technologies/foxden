/**
 * A document's kind, guessed when nobody named one (founder:
 * "infer what can be inferred"; upload is one gesture with no form). Pure, so
 * it is tested on its own and the upload card can show the same guess.
 *
 * The clues are weighed, strongest first:
 *
 * 1. **An image is brand material or nothing.** A screenshot is `other`
 *    unless its name says logo, brand, brochure or packaging; "contract
 *    photo.jpg" is still a photo.
 * 2. **The title and file name.** The first rule in `NAMED` to match wins, so
 *    its order is the precedence: an NDA's name beats a proposal it mentions,
 *    "call prep" is a script before it is anything about a call, and a
 *    README or a notes file is an internal note.
 * 3. **The type the bytes are.** A slide deck is a deck and an HTML file a web
 *    page; a Markdown or text file with nothing else to go on is an internal
 *    note.
 * 4. **The opening of the text**, last and only with more than one sign of the
 *    same kind: one word in a client's notes ("the agreement is next week")
 *    never makes them an agreement or a report (the importer's
 *    dry run over real folders).
 *
 * Nothing matched is `other`. A person changes a guess with one click on the
 * card, or with `update_document`.
 */

interface Rule {
  kind: string;
  /** Matched against lower-cased words, separators turned to spaces. */
  pattern: RegExp;
}

const NAMED: readonly Rule[] = [
  { kind: "agreement", pattern: /\b(nda|non disclosure|mutual confidentiality|confidentiality agreement|master services agreement|msa|contract|agreement|terms and conditions|engagement letter)\b/ },
  { kind: "proposal", pattern: /\b(proposal|quotation|quote|estimate|commercial offer)\b/ },
  { kind: "scope", pattern: /\b(statement of work|sow|scope of work|scope)\b/ },
  { kind: "report", pattern: /\b(audit|assessment|findings|penetration test|pen test|pentest|security review|code review|health check|report)\b/ },
  { kind: "brief", pattern: /\b(brief|rfp|rfq|rfi|request for proposal|request for quotation|tender|invitation to tender|requirements)\b/ },
  { kind: "script", pattern: /\b(call prep|prep|script|talk track|talking points|discussion guide)\b/ },
  { kind: "call_summary", pattern: /\b(call summary|call notes|meeting notes|meeting summary|meeting minutes|minutes|debrief|recap|transcript)\b/ },
  { kind: "deck", pattern: /\b(deck|presentation|slides|slide|pitch|keynote)\b/ },
  { kind: "brand_asset", pattern: /\b(logo|logos|brand|branding|brochure|packaging|style guide|styleguide)\b/ },
  { kind: "internal_note", pattern: /\b(readme|notes?|memo|offer|opportunity|account plan|internal)\b/ },
  { kind: "web_page", pattern: /\b(web page|webpage|landing page)\b/ },
];

/** The signs of a kind in a document's opening; two different ones are needed. */
const SIGNS: ReadonlyArray<{ kind: string; signs: readonly RegExp[] }> = [
  { kind: "agreement", signs: [/\bagreement\b/, /\bnon disclosure\b/, /\bpart(y|ies)\b/, /\bhereinafter\b/, /\bgoverning law\b/, /\bconfidential information\b/, /\bwitness whereof\b/, /\bsignature\b/] },
  { kind: "report", signs: [/\bfindings?\b/, /\bseverity\b/, /\baudit\b/, /\bvulnerabilit(y|ies)\b/, /\brecommendations?\b/, /\bexecutive summary\b/] },
  { kind: "proposal", signs: [/\bproposal\b/, /\bpricing\b/, /\binvestment\b/, /\bdeliverables\b/, /\bquot(e|ation)\b/] },
  { kind: "call_summary", signs: [/\battendees\b/, /\baction items\b/, /\bnext steps\b/, /\bdiscussed\b/, /\bminutes\b/] },
];

/** The kinds the bytes alone say. */
const BY_TYPE: ReadonlyArray<{ kind: string; test: (type: string) => boolean }> = [
  { kind: "deck", test: (t) => t.includes("presentationml") || t === "application/vnd.ms-powerpoint" || t.includes("keynote") },
  { kind: "web_page", test: (t) => t === "text/html" || t === "application/xhtml+xml" },
];

const BRAND = NAMED.find((rule) => rule.kind === "brand_asset")!;

/** What a text file with nothing else to go on is: somebody's note. */
const NOTE_TYPES = new Set(["text/markdown", "text/plain"]);

/** How much of the text is read: its opening, where a document says what it is. */
const OPENING_CHARS = 600;

function words(text: string): string {
  return ` ${text
    .toLowerCase()
    .replace(/\.[a-z0-9]{1,5}$/, " ") // a file name's extension says nothing the type does not
    .replace(/[_\-./\\()[\]{}:;,|+]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()} `;
}

interface KindClues {
  title?: string | null;
  fileName?: string | null;
  /** The type the bytes were sniffed as, never what the client said. */
  contentType?: string | null;
  text?: string | null;
}

/** The kind these clues suggest, from the shipped list; `other` when nothing does. */
export function inferKind(clues: KindClues): string {
  const named = words([clues.title ?? "", clues.fileName ?? ""].join(" "));
  const type = (clues.contentType ?? "").toLowerCase().split(";")[0]!.trim();
  if (type.startsWith("image/")) return BRAND.pattern.test(named) ? "brand_asset" : "other";
  if (named.trim()) {
    for (const rule of NAMED) if (rule.pattern.test(named)) return rule.kind;
  }
  const typed = type ? BY_TYPE.find((t) => t.test(type)) : undefined;
  if (typed) return typed.kind;
  if (NOTE_TYPES.has(type)) return "internal_note";
  const opening = words((clues.text ?? "").slice(0, OPENING_CHARS));
  for (const { kind, signs } of SIGNS) {
    if (signs.filter((sign) => sign.test(opening)).length >= 2) return kind;
  }
  return "other";
}

/** Every kind the rules above can guess, and the two they leave to a person or to nothing. */
const RULED: ReadonlySet<string> = new Set([...NAMED, ...SIGNS, ...BY_TYPE].map((r) => r.kind).concat("internal_note", "other", "profile"));

/**
 * An instance's own kind whose name the title or file name says (#1787
 * follow-up): an admin who adds "Invoice" beside the picker gets it
 * guessed for "invoice-0042.pdf", where the rules above only ever guessed the
 * shipped kinds. A kind the rules already guess keeps their precedence; the
 * longest name wins, so "Purchase order" beats "Order". Null when none is said.
 */
export function ownKindNamed(clues: KindClues, offered: ReadonlyArray<{ key: string; label: string }>): string | null {
  const named = words([clues.title ?? "", clues.fileName ?? ""].join(" "));
  const own = offered
    .filter((k) => !RULED.has(k.key))
    .map((k) => ({ key: k.key, said: words(k.label).trim() }))
    .filter((k) => k.said && named.includes(` ${k.said} `))
    .sort((a, b) => b.said.length - a.said.length);
  return own[0]?.key ?? null;
}

/**
 * The guess as this instance can store it: the kind itself while it is on the
 * instance's list, else `other`, else the list's first kind (an instance that
 * archived `other`). Never the profile, which is a person's choice.
 */
export function offeredKind(guess: string, offered: readonly string[]): string {
  const usable = offered.filter((k) => k !== "profile");
  if (usable.includes(guess)) return guess;
  if (usable.includes("other")) return "other";
  return usable[0] ?? "other";
}
