/**
 * Pure. Every answer says why without quoting the text it read: the plan and the report name the terms
 * found, never the lines.
 */

/**
 * Each term counts once however often it appears. Confidential on three distinct ones together with
 * something from `IN_A_SYSTEM`, or on a CVE id, or on six distinct terms: two terms alone are a pitch, not
 * a finding.
 */
const SECURITY_TERMS: ReadonlyArray<{ term: string; re: RegExp }> = [
  { term: "vulnerability", re: /\bvulnerab(le|ilit(y|ies))\b/i },
  { term: "exploit", re: /\bexploit(s|ed|able|ation)?\b/i },
  { term: "SQL injection", re: /\bsql[\s-]?injection\b|\bsqli\b/i },
  { term: "cross-site scripting", re: /\bcross[\s-]site scripting\b|\bxss\b/i },
  { term: "CSRF", re: /\bcross[\s-]site request forgery\b|\bcsrf\b/i },
  { term: "SSRF", re: /\bserver[\s-]side request forgery\b|\bssrf\b/i },
  { term: "remote code execution", re: /\bremote code execution\b|\brce\b/i },
  { term: "privilege escalation", re: /\bprivilege escalation\b|\bescalate privileges\b/i },
  { term: "IDOR", re: /\binsecure direct object reference\b|\bidor\b/i },
  { term: "authentication bypass", re: /\b(auth(entication)?|authori[sz]ation) bypass\b|\bbypass(es|ed)? (the )?(auth|login|authentication)\b/i },
  { term: "path traversal", re: /\b(path|directory) traversal\b/i },
  { term: "open redirect", re: /\bopen redirect\b/i },
  { term: "hardcoded secret", re: /\bhard[\s-]?coded\b.{0,40}\b(credential|secret|password|key|token)s?\b/i },
  { term: "attacker", re: /\battackers?\b/i },
  { term: "exposed secret", re: /\b(exposed|leaked|leaking|committed) (credential|secret|password|key|token|api key)s?\b/i },
  { term: "missing authorisation", re: /\b(missing|no|broken) (authori[sz]ation|authentication|access control)\b/i },
  { term: "unauthenticated access", re: /\bunauthenticated (access|request|endpoint|user)s?\b/i },
  { term: "OWASP", re: /\bowasp\b/i },
  { term: "CVSS", re: /\bcvss\b/i },
  { term: "attack surface", re: /\battack (surface|vector|chain)s?\b/i },
  { term: "penetration test", re: /\bpenetration test(ing)?\b|\bpen[\s-]?test(ing)?\b/i },
  { term: "rate limiting missing", re: /\b(no|missing|without) rate[\s-]?limit(ing|s)?\b/i },
  { term: "denial of service", re: /\bdenial[\s-]of[\s-]service\b|\bdos attack\b/i },
  { term: "injection", re: /\b(command|code|prompt|header|ldap|nosql|template|html|script|xml) injection\b|\binjection (attack|flaw|vulnerabilit)/i },
  { term: "bypass", re: /\bbypass(es|ed|ing)?\b/i },
  { term: "plaintext secret", re: /\b(plain[\s-]?text|unhashed|unencrypted|in clear text) (password|secret|credential|token|key)s?\b|\b(password|secret|credential|token)s? (stored|kept|sent) (in plain|unencrypted|unhashed)/i },
  { term: "data exposure", re: /\b(data|information|pii|personal data) (leak|leakage|exposure|exposed)\b|\bcross[\s-]tenant\b|\btenant isolation\b/i },
];

const CVE = /\bCVE-\d{4}-\d{4,}\b/i;
/** What puts findings in a real system: a rating, a file and line, an endpoint, a host. */
const IN_A_SYSTEM: readonly RegExp[] = [
  /\b(severity|risk|impact)\W{0,4}(critical|high|medium|low)\b/i,
  /\b(critical|high|medium|low)[\s-](severity|risk)\b/i,
  /\b[\w./-]+\.(ts|tsx|js|jsx|py|php|rb|java|go|cs|sql)[:#]L?\d+\b/,
  /\b(GET|POST|PUT|PATCH|DELETE)\s+\/[\w/{}:.-]+/,
  /(^|\s)\/api\/[\w/{}:.-]+/m,
  /\b(in|on) (production|prod|the live (system|site|app))\b/i,
];

interface FindingsVerdict {
  confidential: boolean;
  terms: string[];
  reason: string | null;
}

export function securityFindings(text: string): FindingsVerdict {
  const terms = SECURITY_TERMS.filter((t) => t.re.test(text)).map((t) => t.term);
  const cve = CVE.test(text);
  const placed = IN_A_SYSTEM.some((re) => re.test(text));
  const confidential = cve || terms.length >= 6 || (terms.length >= 3 && placed);
  if (!confidential) return { confidential: false, terms, reason: null };
  const named = [...(cve ? ["a CVE id"] : []), ...terms].slice(0, 6).join(", ");
  return { confidential: true, terms, reason: `security findings in its text (${named})${placed && !cve ? ", placed in a real system" : ""}` };
}

const NDA_WORDS = /\b(nda|non[\s-]?disclosure|mutual confidentiality|confidentiality agreement|confidentiality undertaking)\b/i;
const SIGNED_NAME = /\b(signed|executed|countersigned|fully[\s-]signed)\b/i;
/**
 * What an e-signature service stamps on a document it completed; a blank signature line on a draft is not
 * one.
 */
const SIGNED_TEXT: readonly RegExp[] = [
  /docusign envelope id/i,
  /\bcertificate of completion\b/i,
  /\belectronically signed\b/i,
  /\bdigitally signed by\b/i,
  /\bsigned (on|by) [A-Z0-9]/,
  /\bdate signed\W{0,3}\d/i,
  /\bsignature certificate\b/i,
  /\baudit trail\b[\s\S]{0,200}\bsigned\b/i,
];

interface AgreementVerdict {
  nda: boolean;
  signed: boolean;
  evidence: string | null;
}

/** A draft NDA is an NDA, not a signed one. */
export function signedAgreement(fileName: string, text: string): AgreementVerdict {
  const name = fileName.replace(/[_\-.]+/g, " ");
  const opening = text.slice(0, 3000);
  const nda = NDA_WORDS.test(name) || NDA_WORDS.test(opening);
  if (!nda) return { nda: false, signed: false, evidence: null };
  if (SIGNED_NAME.test(name) && !/\bunsigned\b/i.test(name)) return { nda, signed: true, evidence: "its name says it is signed" };
  const stamp = SIGNED_TEXT.find((re) => re.test(text));
  if (stamp) return { nda, signed: true, evidence: "an e-signature stamp in its text" };
  return { nda, signed: false, evidence: null };
}

/** How many rows of the same shape make a JSON file a dump rather than a document. */
const RECORD_ROWS = 20;
const DUMP_BYTES = 1024 * 1024;
/** A CSV with more lines than this is an export, not a sheet somebody keeps. */
const CSV_ROWS = 2000;

function largestRecordArray(value: unknown): number {
  const objects = (v: unknown) => (Array.isArray(v) ? v.filter((x) => x !== null && typeof x === "object" && !Array.isArray(x)).length : 0);
  if (Array.isArray(value)) return objects(value);
  if (value && typeof value === "object") return Math.max(0, ...Object.values(value).map(objects));
  return 0;
}

/** Is this structured file a raw data dump? Its reason, or null. */
export function rawDataReason(ext: string, sizeBytes: number, text: string, parsed: unknown): string | null {
  if ((ext === "json" || ext === "xml" || ext === "yaml" || ext === "yml" || ext === "csv" || ext === "tsv") && sizeBytes > DUMP_BYTES) {
    return `structured data over ${Math.round(DUMP_BYTES / 1024)} KB: a raw data export, kept out of the record`;
  }
  if (ext === "json" && parsed !== undefined) {
    const rows = largestRecordArray(parsed);
    if (rows >= RECORD_ROWS) return `${rows} records of data (JSON): raw data, kept out of the record (import the report written from it instead)`;
  }
  if (ext === "csv" || ext === "tsv") {
    const lines = text.split(/\r?\n/).filter((l) => l.trim()).length;
    if (lines > CSV_ROWS) return `${lines} rows of data (${ext.toUpperCase()}): a raw data export, kept out of the record`;
  }
  return null;
}

export interface ReadDecision {
  topics: string[];
  decision: string;
  decidedBy: string | null;
  date: string | null;
  reason: string | null;
  source: string | null;
  scope: "deal" | "company" | "global" | null;
}

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
// An older file says "house" for the global scope.
const scopeOf = (v: unknown): ReadDecision["scope"] => (v === "deal" || v === "company" ? v : v === "global" || v === "house" ? "global" : null);

/**
 * Two shapes: `{ decisions: [{ topics?, decision, decidedBy, date?, reason?, source? }] }` (also with
 * `decidedAt`), or `{ rulings: [{ topic, ruling, by, date }] }`. Null when it is neither, so an ordinary
 * JSON file is never mistaken for one. Entries without words are dropped.
 */
export function readDecisionsFile(parsed: unknown): ReadDecision[] | null {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const obj = parsed as Record<string, unknown>;
  const asList = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x)) : null);
  const decisions = asList(obj.decisions);
  if (decisions && decisions.some((d) => str(d.decision))) {
    return decisions
      .filter((d) => str(d.decision))
      .map((d) => ({
        topics: Array.isArray(d.topics) ? d.topics.map(str).filter((t): t is string => !!t) : str(d.topic) ? [str(d.topic)!] : [],
        decision: str(d.decision)!,
        decidedBy: str(d.decidedBy) ?? str(d.by),
        date: str(d.date) ?? str(d.decidedAt),
        reason: str(d.reason),
        source: str(d.source),
        scope: scopeOf(d.scope),
      }));
  }
  const rulings = asList(obj.rulings);
  if (rulings && rulings.some((r) => str(r.ruling))) {
    return rulings
      .filter((r) => str(r.ruling))
      .map((r) => ({
        topics: str(r.topic) ? [str(r.topic)!] : Array.isArray(r.topics) ? r.topics.map(str).filter((t): t is string => !!t) : [],
        decision: str(r.ruling)!,
        decidedBy: str(r.by) ?? str(r.decidedBy),
        date: str(r.date),
        reason: str(r.reason) ?? str(r.why),
        source: str(r.source),
        scope: scopeOf(r.scope),
      }));
  }
  return null;
}

export interface TopicOption {
  value: string;
  label?: string | null;
}

interface TopicMapping {
  from: string;
  to: string;
  how: string;
}

const topicSlug = (t: string) => t.toLowerCase().trim().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");

/**
 * Free-text topics that mean one of the shipped ones, best key first; the later keys are ones older
 * instances still carry. An instance's own extra topics are reached by key or label, never through this
 * table.
 */
const TOPIC_SYNONYMS: ReadonlyMap<string, readonly string[]> = new Map(
  (
    [
      [["pricing", "prices", "fee", "fees", "cost", "costs", "budget", "rate", "rates", "commercials", "quote"], ["price"]],
      [["payment", "payments", "payment_term", "billing", "invoicing", "invoice", "invoices", "deposit"], ["payment_terms"]],
      [["timeline", "timing", "timeframe", "schedule", "length", "deadline", "deadlines", "dates"], ["duration"]],
      [["staffing", "people", "resourcing", "who"], ["team"]],
      [["deliverables", "deliverable", "in_scope", "out_of_scope", "inclusions", "exclusions"], ["scope"]],
      [["contract", "contracts", "legal", "terms_and_conditions", "warranty", "liability", "ip"], ["terms"]],
      [["hosting", "infrastructure", "infra", "data_residency", "servers"], ["technical", "hosting"]],
      [["tech", "technology", "technical", "stack", "architecture", "security", "integration", "integrations"], ["technical"]],
      [["never_say", "never", "do_not_say", "dont_say", "don_t_say", "avoid", "never_mention", "taboo"], ["messaging", "never_say"]],
      [["positioning", "messaging", "message", "tone", "pitch", "narrative", "framing", "language", "copy"], ["messaging", "positioning"]],
    ] as const
  ).flatMap(([words, keys]) => words.map((w) => [w, keys] as const)),
);

/** For a decision that names no topic. Keys best first, as above. */
const TOPIC_WORDS: ReadonlyArray<{ keys: readonly string[]; re: RegExp }> = [
  { keys: ["payment_terms"], re: /\b(payment terms?|paid (per|on|in|monthly|upfront)|deposit|invoice[sd]?|instal?lments?|upfront|net \d+|billing)\b/i },
  { keys: ["price"], re: /\b(price[sd]?|pricing|fee|fees|cost|costs|rate|budget|discount)\b/i },
  { keys: ["duration"], re: /\b(duration|timeline|deadline|\d+\s?(weeks?|months?|days?)|one[\s-](week|month)|sprint length|start date|go[\s-]live)\b/i },
  { keys: ["team"], re: /\b(team|staffing|who (builds|runs|leads)|developer|engineer|led by)\b/i },
  { keys: ["technical", "hosting"], re: /\b(hosting|hosted|servers?|cloud|data residency|aws|azure|gcp|architecture|tech stack|integration)\b/i },
  { keys: ["messaging", "never_say"], re: /\b(never (say|mention|talk|call|show|use)|do not (say|mention|show)|don'?t (say|mention|show)|avoid (saying|mentioning))\b/i },
  { keys: ["scope"], re: /\b(scope|in scope|out of scope|deliverables?|includes?|left out|excluded?)\b/i },
  { keys: ["terms"], re: /\b(terms|contract|warranty|liability|intellectual property|notice period|termination)\b/i },
  { keys: ["messaging", "positioning"], re: /\b(position(ing)?|messag(e|ing)|pitch|framing|tone|lead with)\b/i },
];

/** Each code and its symbol, before a digit ("AED 5,000", "$5"). The instance's list, never a list of ours. */
function amountIn(currencies: readonly string[]): RegExp | null {
  const marks = new Set<string>();
  for (const currency of currencies) {
    marks.add(currency);
    for (const currencyDisplay of ["symbol", "narrowSymbol"] as const) {
      try {
        const symbol = new Intl.NumberFormat("en", { style: "currency", currency, currencyDisplay }).formatToParts(1).find((p) => p.type === "currency")?.value;
        if (symbol) marks.add(symbol);
      } catch {
        // Not a code Intl knows: the code alone.
      }
    }
  }
  if (marks.size === 0) return null;
  const alternatives = [...marks].sort((a, b) => b.length - a.length).map((m) => m.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return new RegExp(`(?<![a-z])(${alternatives.join("|")})\\s?\\d`, "i");
}

/**
 * A named topic lands on the option with that key, else that label, else the synonym, else `other`. A
 * decision naming none is read for its words, an amount in one of `currencies` meaning price. The mapping
 * goes in the plan for a person to correct.
 */
export function topicsFor(
  read: ReadDecision,
  offered: readonly TopicOption[],
  currencies: readonly string[] = [],
): { topics: string[]; guessed: boolean; mapping: TopicMapping[] } {
  const keys = offered.map((o) => o.value);
  const fallback = keys.includes("other") ? "other" : (keys[0] ?? "other");
  const mapping: TopicMapping[] = [];
  for (const named of read.topics) {
    const slug = topicSlug(named);
    if (!slug) continue;
    const byKey = keys.find((k) => k === slug);
    const byLabel = byKey ? undefined : offered.find((o) => o.label && topicSlug(o.label) === slug)?.value;
    const bySynonym = byKey || byLabel ? undefined : TOPIC_SYNONYMS.get(slug)?.find((k) => keys.includes(k));
    if (byKey) mapping.push({ from: named, to: byKey, how: "its key" });
    else if (byLabel) mapping.push({ from: named, to: byLabel, how: "its label" });
    else if (bySynonym) mapping.push({ from: named, to: bySynonym, how: "a synonym" });
    else mapping.push({ from: named, to: fallback, how: "no topic here matches it" });
  }
  if (mapping.length === 0) {
    const amount = amountIn(currencies);
    for (const t of TOPIC_WORDS) {
      const key = t.keys.find((k) => keys.includes(k));
      const said = t.re.test(read.decision) || (t.keys[0] === "price" && !!amount?.test(read.decision));
      if (key && said && !mapping.some((m) => m.to === key)) mapping.push({ from: "(its words)", to: key, how: "guessed from the decision's words" });
    }
    for (const o of offered) {
      const said = o.label ? topicSlug(o.label).replaceAll("_", " ") : "";
      if (!said || o.value === fallback || TOPIC_WORDS.some((t) => t.keys.includes(o.value)) || mapping.some((m) => m.to === o.value)) continue;
      if (` ${topicSlug(read.decision).replaceAll("_", " ")} `.includes(` ${said} `)) mapping.push({ from: "(its words)", to: o.value, how: "guessed from the decision's words" });
    }
    if (mapping.length === 0) mapping.push({ from: "(none named)", to: fallback, how: "nothing named or said a topic" });
  }
  const topics = [...new Set(mapping.map((m) => m.to))].slice(0, 10);
  return { topics, guessed: mapping.some((m) => m.how !== "its key" && m.how !== "its label"), mapping };
}

const ISO_DATE = /(?:^|[^\d])(\d{4})-(\d{2})-(\d{2})(?:[^\d]|$)/;
const COMPACT_DATE = /(?:^|[^\d])(20\d{2})(\d{2})(\d{2})(?:[^\d]|$)/;

/** As YYYY-MM-DD, only when it is a real date. */
export function dateInName(name: string): string | null {
  const m = name.match(ISO_DATE) ?? name.match(COMPACT_DATE);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || y < 1990 || y > 2100) return null;
  return `${m[1]}-${m[2]}-${m[3]}`;
}

const longDate = (iso: string) =>
  new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

const unquote = (v: string) => v.trim().replace(/^(["'])(.*)\1$/, "$2").trim();
const plainHeading = (h: string) => h.replace(/[*_`]/g, "").replace(/\s+/g, " ").trim();

/** Its front matter's `title` (with its `subtitle`), else an H1 that opens it. */
function markdownTitle(text: string): string | null {
  const front = text.match(/^\uFEFF?---\r?\n([\s\S]*?)\r?\n---\s*(\r?\n|$)/);
  if (front) {
    const field = (name: string) => front[1]!.match(new RegExp(`^${name}:\\s*(.+)$`, "m"))?.[1];
    const title = field("title") ? unquote(field("title")!) : "";
    const subtitle = field("subtitle") ? unquote(field("subtitle")!) : "";
    if (title) return subtitle ? `${title}: ${subtitle}` : title;
  }
  // An H1 counts only when it opens the file; one further down names a section.
  const body = front ? text.slice(front[0].length) : text;
  const first = body.split(/\r?\n/).find((l) => l.trim() && !/^<!--.*-->$/.test(l.trim()));
  const h1 = first?.match(/^#\s+(.+?)\s*#*\s*$/)?.[1];
  return h1 ? plainHeading(h1) : null;
}

/**
 * A Markdown file's own title, else its name in words ("2026-09-23-technical-audit.pdf" is "Technical
 * audit, "). Never longer than Fennec allows.
 */
export function titleFor(fileName: string, text: string | null): string {
  const own = text ? markdownTitle(text) : null;
  if (own && own.length >= 3) return own.slice(0, 200);

  const date = dateInName(fileName);
  const stem = fileName.replace(/\.[^.]+$/, "");
  const words = stem
    .replace(ISO_DATE, " ")
    .replace(COMPACT_DATE, " ")
    .replace(/[_\-.]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const sentence = words ? words.charAt(0).toUpperCase() + words.slice(1) : stem;
  return (date ? `${sentence}, ${longDate(date)}` : sentence).slice(0, 200);
}
