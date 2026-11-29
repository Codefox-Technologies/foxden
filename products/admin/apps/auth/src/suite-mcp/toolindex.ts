/**
 * The gateway's tool index: what `foxden_find_tools` searches and
 * reads for named `tools`.
 *
 * The suite lists about 800 tools. Every one's schema in a model's context is
 * tens of thousands of tokens spent before the first question, and a model
 * choosing among 800 names chooses worse than among ten. So a connection can
 * list a handful of gateway tools instead (`?mode=compact`) and find the rest
 * here, by what it wants to do: a ranked list of one line per tool, each line
 * enough to call the tool when its arguments are simple, and the full schema
 * on request for the few it picks.
 *
 * Pure, and built per request from the listing the gateway already holds (the
 * per-identity tool cache), so it indexes exactly what this person reaches on
 * this connection, hidden and filtered tools already gone. Building it for 800
 * tools is a few milliseconds; nothing is stored.
 *
 * Ranking is BM25 over weighted fields (name, title, a description's first
 * sentence above the rest of it, parameter names, descriptions and listed
 * values, and a few words per product), with light English stemming that
 * spells American words the suite's British way. No embeddings and no network:
 * the words a model searches with are the words a tool's own name and
 * description use, and a lexical index answers the same way on every box.
 *
 * Measured, not guessed: `toolindex.eval.test.ts` runs the index over
 * `toolindex.eval.json` (requests in people's own words, each with the tool
 * that answers it, against every product's real tools, read offline by
 * `toolcatalogue.testkit.ts`) and fails below its floors. A search that misses in use
 * becomes a case there first.
 */

export interface IndexableTool {
  name: string;
  title?: unknown;
  description?: unknown;
  inputSchema?: unknown;
  annotations?: unknown;
}

/**
 * A few words a person uses for each product that its tools' own text may not,
 * so "signature" finds Corsac and "ticket" finds Pulse. Data, one row per
 * prefix in `SUITE_PRODUCTS`.
 */
export const PRODUCT_WORDS: Readonly<Record<string, string>> = {
  arctic: "meetings meeting notes recording transcript calendar notetaker bot attendees action items",
  fennec: "crm sales leads deals contacts companies pipeline stages quotes tasks forecast reports",
  corsac: "signatures sign signing esign documents envelopes templates recipients",
  pampas: "forms surveys questionnaires responses respondents submissions",
  library: "docs documents pages wiki knowledge files notes spaces rooms",
  cape: "calls phone dialer telephony callbacks worklist voicemail",
  pulse: "delivery projects work items tickets issues bugs workstreams sprints plans roadmap",
  admin: "people users organisations organizations grants access keys invitations audit",
  culpeo: "support conversations inbox chat messages slack whatsapp customers helpdesk",
};

const STOPWORDS = new Set(
  (
    "a an and any are as at be by can do for from has have how i in into is it its me my of on one or our that the their them this to up use using was what when where which who with you your " +
    "about again all also am been but could did does don doesn hasn haven he her here him his isn just let ll might must need not now please re right s she should so some someone somebody still t than then " +
    "there these they those us ve via want wants we were whose why will would yet"
  ).split(" "),
);

/**
 * American spellings, and the British doubled `l`, as the suite writes them (British), on both sides before stemming,
 * so "color" meets "colour" and "dialing" meets "dialling". `-ize`/`-yze` are a rule in `spelling`; these are the rest.
 */
const SPELLINGS: ReadonlyArray<readonly [string, string]> = [
  ["color", "colour"],
  ["favor", "favour"],
  ["favorite", "favourite"],
  ["behavior", "behaviour"],
  ["honor", "honour"],
  ["labor", "labour"],
  ["catalog", "catalogue"],
  ["center", "centre"],
  ["gray", "grey"],
  ["enroll", "enrol"],
  ["fulfill", "fulfil"],
  ["dialing", "dialling"],
  ["dialed", "dialled"],
  ["dialer", "dialler"],
  ["canceled", "cancelled"],
  ["canceling", "cancelling"],
  ["labeled", "labelled"],
  ["labeling", "labelling"],
  ["modeling", "modelling"],
  ["traveling", "travelling"],
  ["signaling", "signalling"],
];

const SPELLING = new Map<string, string>(
  SPELLINGS.flatMap(([us, uk]) => ["", "s", "ed", "ing", "er", "ers", "ful"].map((suffix) => [us + suffix, uk + suffix] as const)),
);

/** One word in the suite's (British) spelling: `organization` → `organisation`, `analyze` → `analyse`. */
export function spelling(word: string): string {
  const listed = SPELLING.get(word);
  if (listed) return listed;
  return word.replace(/^([a-z]{3,})iz(e|es|ed|ing|ation|ations|er|ers)$/, "$1is$2").replace(/^([a-z]{2,})yz(e|es|ed|ing)$/, "$1ys$2");
}

/**
 * Light suffix stripping, the same for a query and a tool, so "leads" meets "lead", "assigning" meets
 * "assign" and "archived" meets "archive" (a final e goes too: both are "archiv").
 */
export function stem(word: string): string {
  let stemmed = STEMS.get(word);
  if (stemmed === undefined) {
    const base = strip(spelling(word));
    stemmed = base.length > 3 && base.endsWith("e") ? base.slice(0, -1) : base;
    if (STEMS.size >= MAX_STEMS) STEMS.clear();
    STEMS.set(word, stemmed);
  }
  return stemmed;
}

/**
 * Every word stemmed so far. The suite's tools share a vocabulary of a few thousand words, so this is much of what
 * building an index costs, and every query stems its words again. Bounded, as queries bring words too.
 */
const STEMS = new Map<string, string>();
const MAX_STEMS = 50_000;

function strip(word: string): string {
  if (word.length <= 3) return word;
  if (word.endsWith("ies") && word.length > 4) return `${word.slice(0, -3)}y`;
  if (word.endsWith("sses")) return word.slice(0, -2);
  if (/(?:ss|us|is)$/.test(word)) return word;
  if (/(?:x|ch|sh)es$/.test(word)) return word.slice(0, -2);
  if (word.endsWith("ing") && word.length > 5) return word.slice(0, -3);
  if (word.endsWith("ed") && word.length > 4) return word.slice(0, -2);
  if (word.endsWith("s")) return word.slice(0, -1);
  return word;
}

/** Words of a text as written: camelCase and snake_case split, lowercased, stopwords out. */
const words = (text: string): string[] =>
  text
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w && !STOPWORDS.has(w));

/** Words of a text, stemmed: what the index stores and a query is matched by. */
export function tokens(text: string): string[] {
  return words(text).map(stem);
}

const str = (v: unknown): string => (typeof v === "string" ? v : "");

interface Property {
  type?: unknown;
  enum?: unknown;
  description?: unknown;
  items?: { type?: unknown };
}

const propertiesOf = (schema: unknown): Record<string, Property> => {
  const p = (schema as { properties?: unknown } | undefined)?.properties;
  return p && typeof p === "object" && !Array.isArray(p) ? (p as Record<string, Property>) : {};
};

const requiredOf = (schema: unknown): Set<string> => {
  const r = (schema as { required?: unknown } | undefined)?.required;
  return new Set(Array.isArray(r) ? r.filter((x): x is string => typeof x === "string") : []);
};

/** A parameter's type in a few characters: `string`, `integer[]`, `"open"|"won"`, `string|null`. */
function typeWord(p: Property): string {
  if (Array.isArray(p.enum) && p.enum.length > 0 && p.enum.length <= 4 && p.enum.every((e) => typeof e === "string")) {
    return p.enum.map((e) => JSON.stringify(e)).join("|");
  }
  const one = (t: unknown, items?: { type?: unknown }): string => {
    if (t === "array") return `${typeof items?.type === "string" ? items.type : "any"}[]`;
    return typeof t === "string" ? t : "any";
  };
  if (Array.isArray(p.type)) return p.type.map((t) => one(t, p.items)).join("|");
  return one(p.type, p.items);
}

/** The most parameters a signature line spells out; the rest are counted. */
const SIGNATURE_PARAMS = 8;

/**
 * How to call a tool, in one line: `fennec_assign_leads(leadIds: string[], ownerId: string|null)`.
 * Required parameters first; an optional one ends in `?`; `confirm` is left out, as the gateway answers it.
 */
export function signature(tool: IndexableTool): string {
  const props = propertiesOf(tool.inputSchema);
  const required = requiredOf(tool.inputSchema);
  const names = Object.keys(props).filter((n) => n !== "confirm");
  names.sort((a, b) => Number(required.has(b)) - Number(required.has(a)));
  const shown = names.slice(0, SIGNATURE_PARAMS).map((n) => `${n}${required.has(n) ? "" : "?"}: ${typeWord(props[n]!)}`);
  const more = names.length - shown.length;
  return `${tool.name}(${shown.join(", ")}${more > 0 ? `, …${more} more` : ""})`;
}

/** The longest summary a line carries. */
const SUMMARY_CHARS = 140;

/**
 * A description split once, for both `summary` and the index: the first sentence as a line shows it (cut to
 * `SUMMARY_CHARS`), and everything else, which is what a cut sentence lost (from the start of the word it
 * cut) and the sentences after it. Whitespace is collapsed first, so a newline inside the first sentence
 * ends nothing, and every word of a description is in exactly one of the two.
 */
function split(description: unknown): { first: string; cut: boolean; rest: string } {
  const text = str(description).replace(/^[A-Z][\w ]{0,20}: /, "").replace(/\s+/g, " ").trim();
  const sentence = text.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? text;
  const after = text.slice(sentence.length);
  if (sentence.length <= SUMMARY_CHARS) return { first: sentence, cut: false, rest: after };
  const shown = sentence.slice(0, SUMMARY_CHARS - 1);
  const wordStart = /\s/.test(sentence[shown.length] ?? " ") ? shown.length : shown.lastIndexOf(" ") + 1;
  return { first: shown.trimEnd(), cut: true, rest: `${sentence.slice(wordStart)}${after}` };
}

/** A description's first sentence, without the `Fennec: ` the gateway prefixed (the name says the product). */
export function summary(description: unknown): string {
  const { first, cut } = split(description);
  return cut ? `${first}…` : first;
}

/**
 * What a tool does to the world, from the product's own hints: `read`, `write`,
 * or `destructive`, with `, external` for one that sends or pays outside the suite.
 * Unset hints follow MCP's defaults (not read-only, destructive, open-world), the cautious answer.
 */
export function effect(annotations: unknown): string {
  const a = (annotations ?? {}) as { readOnlyHint?: unknown; destructiveHint?: unknown; openWorldHint?: unknown };
  if (a.readOnlyHint === true) return "read";
  const kind = a.destructiveHint === false ? "write" : "destructive";
  return a.openWorldHint === false ? kind : `${kind}, external`;
}

/** One tool as a search result reads: signature, effect, first sentence. */
export const line = (tool: IndexableTool): string => `${signature(tool)} [${effect(tool.annotations)}] ${summary(tool.description)}`;

/** Another tool's name in a description (`from list_pipelines`) says where an argument comes from, not what this tool does. */
const withoutToolNames = (text: string) => text.replace(/\b[a-z0-9]+(?:_[a-z0-9]+)+\b/g, " ");

/** The description after what `summary` shows: the rest of a cut first sentence, then the sentences after it. */
const rest = (description: unknown) => split(description).rest;

/** A parameter's listed values (`"open"|"won"|"lost"`), which name what the tool can set or filter by. */
const valuesOf = (p: Property) =>
  Array.isArray(p.enum) ? p.enum.filter((v): v is string => typeof v === "string").slice(0, 24).join(" ") : "";

/**
 * What each part of a tool counts for. The name and the first sentence say what the tool does; the rest of a long
 * description mostly says how, and would otherwise outweigh both.
 */
const FIELDS = [
  { weight: 3, text: (t: IndexableTool) => t.name.replace(/^[a-z0-9]+_/, "") },
  { weight: 2, text: (t: IndexableTool) => str(t.title) },
  { weight: 1.5, text: (t: IndexableTool) => withoutToolNames(summary(t.description)) },
  { weight: 0.3, text: (t: IndexableTool) => withoutToolNames(rest(t.description)) },
  // A parameter's name is an identifier: its words count for the tool, but one it runs together ("hangup" in
  // `hangupBinUrl`) is not a word the tool writes (`spoken`), so "hangup" typed for "hang up" is still read apart.
  { weight: 0.5, identifier: true, text: (t: IndexableTool) => Object.keys(propertiesOf(t.inputSchema)).join(" ") },
  {
    weight: 0.5,
    text: (t: IndexableTool) =>
      Object.values(propertiesOf(t.inputSchema))
        .map((p) => `${withoutToolNames(str(p.description))} ${valuesOf(p)}`)
        .join(" "),
  },
  {
    weight: 0.5,
    text: (t: IndexableTool) => {
      const prefix = t.name.split("_", 1)[0]!;
      return prefix in PRODUCT_WORDS ? `${prefix} ${PRODUCT_WORDS[prefix]}` : "";
    },
  },
] as const;

const K1 = 1.2;
const B = 0.3;

/**
 * Words people use for the same job, matched at `SYNONYM_WEIGHT` so a tool's own word still wins:
 * "cancel the signature request" finds Corsac's void, "ticket" finds Pulse's work items. Data, one
 * group per line; a word may sit in more than one group. Stemmed once, at load.
 */
const SYNONYM_GROUPS: readonly string[] = [
  "cancel void revoke withdraw stop abort",
  "delete remove destroy erase trash",
  "archive hide",
  "update edit change modify set rename",
  "create add new make",
  "get fetch show view read detail",
  "search find lookup look query",
  "send email mail message notify reply",
  "remind reminder nudge chase",
  "person people user member staff employee colleague teammate",
  "contact person lead",
  "company account organisation organization org client customer",
  "ticket issue bug work item task",
  "document doc file pdf attachment",
  "page note wiki article",
  "signature sign esign signer envelope",
  "meeting recording",
  "transcript transcription",
  "form survey questionnaire",
  "reply respond answer message",
  "bug problem raise report",
  "report stats statistic metric analytics kpi summary dashboard",
  "assign owner reassign",
  "schedule book",
  "move advance progress",
  "won win close closed",
  "price pricing cost quote",
  "export download",
  "import upload",
];

const SYNONYMS: ReadonlyMap<string, readonly string[]> = (() => {
  const map = new Map<string, Set<string>>();
  for (const group of SYNONYM_GROUPS) {
    const words = [...new Set(group.split(" ").map(stem))];
    for (const w of words) {
      const set = map.get(w) ?? new Set<string>();
      for (const other of words) if (other !== w) set.add(other);
      map.set(w, set);
    }
  }
  return new Map([...map].map(([w, set]) => [w, [...set]]));
})();

/**
 * Beside `SYNONYM_GROUPS` (words for the same job, either way round): words a person uses for what the suite's
 * tools call something else, written once. Each word on the left also searches for the words on the right, never
 * the other way, so "ticket" finds a work item while "item" does not drag in every ticket.
 *
 * `=deal` marks the same thing under another name (an opportunity is a deal), which counts as much as the person's
 * own word. A plain word is only related, and counts at `SYNONYM_WEIGHT` unless the person's own word is in no
 * tool at all ("questionnaire"), when the expansion is all there is to go on.
 *
 * Suite vocabulary only: a word goes here when the suite names the thing otherwise, never to steer one query.
 */
export const SUITE_SYNONYMS: Readonly<Record<string, string>> = {
  // Records
  opportunity: "=deal",
  quotation: "=quote",
  firm: "company",
  account: "company user",
  customer: "contact visitor",
  rep: "owner user",
  // A campaign's prospect is a record of its own; a person calling a lead a prospect still finds the lead.
  prospect: "lead contact",
  // Signing (Corsac)
  agreement: "document sign",
  contract: "document sign paper",
  nda: "document sign",
  envelope: "=document",
  paperwork: "document paper",
  signer: "=recipient sign",
  esign: "=sign",
  box: "field",
  // Forms (Pampas)
  survey: "=form",
  questionnaire: "=form",
  submission: "=response",
  // An enquiry arrives as a form's response and is worked as a lead.
  enquiry: "=response =lead",
  answer: "response",
  feedback: "response",
  fill: "response",
  // Docs (Library)
  wiki: "page library search",
  doc: "page",
  docs: "page",
  playbook: "page",
  handbook: "page",
  article: "knowledge page",
  paragraph: "part",
  faq: "knowledge",
  // Delivery (Pulse)
  ticket: "=work item",
  broken: "bug raise",
  engagement: "=workstream",
  project: "workstream",
  attach: "attachment upload",
  // Support (Culpeo)
  chat: "conversation",
  reply: "message send",
  helpdesk: "inbox conversation",
  support: "conversation inbox",
  bot: "agent notetaker",
  // Calls and meetings (Cape, Arctic)
  phone: "call",
  // A call ringing on a Cape console is an offer.
  ring: "call offer",
  rang: "call rung",
  rung: "call",
  dial: "call",
  recorder: "notetaker",
  standup: "meeting",
  video: "recording",
  // Work and reporting
  new: "newest",
  latest: "=newest",
  follow: "task",
  done: "complete",
  tick: "done complete",
  finish: "complete",
  deadline: "expire expiry",
  happen: "timeline activity",
  recently: "timeline activity",
  long: "time days",
  quickly: "fast",
  respond: "answer responsiveness",
  agree: "decision decide",
  belong: "own owner",
  automatic: "automation",
  automatically: "automation",
  pay: "payout payment",
  commission: "payout",
  referral: "partner",
  slip: "risk",
  spreadsheet: "csv import",
  excel: "csv",
  // People and access
  administrator: "admin role",
  promote: "role",
  leaver: "suspend",
  offboard: "suspend revoke",
  access: "grant",
  assign: "assignee owner",
  free: "available",
  overloaded: "load allocation",
  busy: "load",
  off: "disable",
  // Setup
  configure: "setup",
  webhook: "event subscription destination",
  notify: "event notification",
  // Verbs
  back: "restore unarchive reopen",
  undo: "restore revert",
  twice: "duplicate",
  failed: "retry dead",
  typo: "update correct",
  fix: "update correct",
  show: "list get",
  display: "list",
  view: "list get",
  build: "create",
  raise: "create",
};

/**
 * Phrases whose words mean nothing alone (most are stopwords) and something together, read off the query before it
 * is split into words: what each becomes.
 */
const PHRASES: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bwho am i\b/g, "whoami"],
  [/\bwho (?:did|changed|edited|deleted|removed)\b/g, "audit"],
  [/\btake away\b/g, "revoke"],
  // What "came in" is the newest of what a list holds, read newest first.
  [/\b(?:came|come|comes|coming) in\b/g, "newest"],
  // Written with a hyphen or a space, these are one word the suite knows.
  [/\bstand[- ]ups?\b/g, "standup"],
];

const SUITE_SYNONYM_TERMS = new Map<string, Array<{ term: string; equal: boolean }>>(
  Object.entries(SUITE_SYNONYMS).map(([word, also]) => [
    stem(word),
    also.split(" ").flatMap((w) => tokens(w.replace(/^=/, "")).map((term) => ({ term, equal: w.startsWith("=") }))),
  ]),
);

/** How much each kind of match counts against the word itself (1). */
const SYNONYM_WEIGHT = 0.6;
const PREFIX_WEIGHT = 0.8;
const TYPO_WEIGHT = [1, 0.7, 0.5] as const;
/** Completions a half-typed word expands to, shortest first; past that it is not yet a word. */
const MAX_PREFIX_TERMS = 24;
/** A query that names the whole of a tool's name ("move deals stage") is asking for that tool. */
const WHOLE_NAME_BOOST = 1.25;
/**
 * How much a query naming an app ("search pages in library") lifts that app's tools over another app's that share its words, and
 * another app's tool that names it ("look the visitor up in Fennec" is Culpeo's `get_fennec_person`).
 */
const NAMED_APP_BOOST = 2;
/** How much a query covering part of a tool's name lifts it, in proportion (the whole name is `WHOLE_NAME_BOOST` on top). */
const NAME_COVER = 0.5;
/** How much each word of what an app is for ("survey", "signature") lifts that app's tools, up to `DOMAIN_MAX`. */
const DOMAIN_BOOST = 0.15;
const DOMAIN_MAX = 2;
/** How much a question ("who still needs to sign", "show my favourites") lifts the tools that only read. */
const ASKING_BOOST = 1.15;

/** Other words a query may name an app by, beyond its prefix: its display name, or what people call it. */
const APP_NAMES: Readonly<Record<string, string>> = {
  fennec: "crm",
  library: "vulpes",
  admin: "console",
};

/**
 * Admin is where access to every other app is given and taken, so "give her access to Corsac" names Corsac and
 * means Admin: a query about access that names an app lifts Admin's tools as much as that app's.
 */
const ACCESS_APP = "admin";
const ACCESS_TERMS = new Set(tokens("access grant revoke"));

/** A word's apps, when it is one of what they are for (`PRODUCT_WORDS`). */
const DOMAIN = new Map<string, string[]>();
for (const [prefix, text] of Object.entries(PRODUCT_WORDS)) {
  for (const term of new Set(tokens(text))) DOMAIN.set(term, [...(DOMAIN.get(term) ?? []), prefix]);
}

/** Words that make a query a question about what is there rather than a change, read before stopwords go. */
const ASKING = new Set("who what which where when how whose show find search see view display read count".split(" "));
/** A tool's first word that says it changes something, for a tool whose product states no `readOnlyHint`. */
const WRITE_VERBS = new Set(
  (
    "accept acknowledge add advance apply archive assign attach backfill book cancel capture claim classify comment complete confirm " +
    "control convert create decline define delete detect disconnect discard dismiss disqualify dispatch draft duplicate edit email end " +
    "enhance enrich finish force generate grant hang hold import invite label leave link log map mark merge move open order patch pin " +
    "place plan prepare presign propose provision publish push qualify raise reassign recompute record refresh reinstate reissue release " +
    "relink remind remove rename reopen repair replay request require resend reset resolve restore retry return revert revoke run save " +
    "schedule send set skip start stop suspend tag take test transfer triage unarchive unlink unpublish update upload verify void watch " +
    "withdraw wrap"
  ).split(" "),
);

/** Whether a tool only reads: its product's own hint, else its first word. */
function readsOnly(tool: IndexableTool): boolean {
  const hinted = (tool.annotations as { readOnlyHint?: unknown } | undefined)?.readOnlyHint;
  if (typeof hinted === "boolean") return hinted;
  return !WRITE_VERBS.has(tool.name.replace(/^[a-z0-9]+_/, "").split("_", 1)[0]!);
}

export interface ToolIndex {
  tools: readonly IndexableTool[];
  byName: ReadonlyMap<string, IndexableTool>;
  /** Per term, the tools carrying it and its weighted frequency there. */
  postings: ReadonlyMap<string, ReadonlyArray<readonly [doc: number, tf: number]>>;
  len: Float64Array;
  avgLen: number;
  /** Each tool's own name words (its prefix aside), for the whole-name match. */
  nameTerms: ReadonlyArray<readonly string[]>;
  /** Per tool, whether it only reads. */
  reads: readonly boolean[];
  /** Every term, grouped by length, for the typo and prefix lookups. */
  vocabByLength: ReadonlyMap<number, readonly string[]>;
  /** A term's shortest written form ("archiv" is "archive"), to say what a typo was read as. */
  surface: ReadonlyMap<string, string>;
  /** The terms tools write in a name, title or description; a parameter's name alone is an identifier, not writing. */
  spoken: ReadonlySet<string>;
}

export function buildIndex(tools: readonly IndexableTool[]): ToolIndex {
  const postings = new Map<string, Array<[number, number]>>();
  const len = new Float64Array(tools.length);
  const nameTerms: string[][] = [];
  const surface = new Map<string, string>();
  const spoken = new Set<string>();
  tools.forEach((tool, doc) => {
    const counts = new Map<string, number>();
    for (const field of FIELDS) {
      for (const word of words(field.text(tool))) {
        const term = stem(word);
        const seen = surface.get(term);
        if (seen === undefined || word.length < seen.length) surface.set(term, word);
        if (!("identifier" in field)) spoken.add(term);
        counts.set(term, (counts.get(term) ?? 0) + field.weight);
        len[doc]! += field.weight;
      }
    }
    for (const [term, tf] of counts) {
      const list = postings.get(term);
      if (list) list.push([doc, tf]);
      else postings.set(term, [[doc, tf]]);
    }
    nameTerms.push([...new Set(tokens(FIELDS[0].text(tool)))]);
  });
  const avgLen = tools.length ? len.reduce((a, b) => a + b, 0) / tools.length : 1;
  const vocabByLength = new Map<number, string[]>();
  for (const term of postings.keys()) {
    const list = vocabByLength.get(term.length);
    if (list) list.push(term);
    else vocabByLength.set(term.length, [term]);
  }
  for (const list of vocabByLength.values()) list.sort();
  return { tools, byName: new Map(tools.map((t) => [t.name, t])), postings, len, avgLen, nameTerms, reads: tools.map(readsOnly), vocabByLength, surface, spoken };
}

/**
 * Edit distance with adjacent transpositions (optimal string alignment), stopping as soon as it
 * must exceed `max`: "trasncript" is one edit from "transcript".
 */
export function editDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev2: number[] = [];
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let d = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d = Math.min(d, prev2[j - 2]! + 1);
      cur.push(d);
      if (d < rowMin) rowMin = d;
    }
    if (rowMin > max) return max + 1;
    prev2 = prev;
    prev = cur;
  }
  return prev[b.length]!;
}

/** Typos a word may carry: none under four letters (too many near neighbours), one up to six, two past that. */
const typosAllowed = (word: string): number => (word.length < 4 ? 0 : word.length <= 6 ? 1 : 2);

interface Variant {
  term: string;
  weight: number;
}

/**
 * What one query word matches in this index, each with its weight: the word itself, its synonyms,
 * and, only when the index has never seen the word, its completions (a half-typed word) or else its
 * nearest spellings (a typo). A word the index knows is never "corrected".
 */
function variantsOf(index: ToolIndex, word: string): { variants: Variant[]; readAs?: string } {
  const variants: Variant[] = [];
  const known = index.postings.has(word);
  if (known) variants.push({ term: word, weight: 1 });
  for (const s of SYNONYMS.get(word) ?? []) if (index.postings.has(s)) variants.push({ term: s, weight: SYNONYM_WEIGHT });
  // The suite's own words: in full for the same thing under another name, or for a word no tool uses.
  let directed = false;
  for (const { term, equal } of SUITE_SYNONYM_TERMS.get(word) ?? []) {
    if (!index.postings.has(term)) continue;
    variants.push({ term, weight: equal || !known ? 1 : SYNONYM_WEIGHT });
    directed = true;
  }
  if (known || directed) return { variants };

  if (word.length >= 3) {
    const completions: string[] = [];
    for (const [length, terms] of index.vocabByLength) {
      if (length <= word.length) continue;
      for (const t of terms) if (t.startsWith(word)) completions.push(t);
    }
    completions.sort((a, b) => a.length - b.length || a.localeCompare(b));
    for (const t of completions.slice(0, MAX_PREFIX_TERMS)) variants.push({ term: t, weight: PREFIX_WEIGHT });
    if (completions.length) return { variants };
  }

  const max = typosAllowed(word);
  if (!max) return { variants };
  const near: Array<{ term: string; d: number }> = [];
  for (let length = word.length - max; length <= word.length + max; length++) {
    for (const t of index.vocabByLength.get(length) ?? []) {
      const d = editDistance(word, t, max);
      if (d <= max) near.push({ term: t, d });
    }
  }
  if (!near.length) return { variants };
  // A typo rarely changes the first letter ("asign" is "assign", not "sign"), then the commoner word wins.
  const keepsFirst = (t: string) => (t[0] === word[0] ? 0 : 1);
  near.sort(
    (a, b) =>
      a.d - b.d ||
      keepsFirst(a.term) - keepsFirst(b.term) ||
      index.postings.get(b.term)!.length - index.postings.get(a.term)!.length ||
      a.term.localeCompare(b.term),
  );
  const best = near[0]!.d;
  for (const n of near.filter((x) => x.d === best).slice(0, 4)) variants.push({ term: n.term, weight: TYPO_WEIGHT[n.d]! });
  return { variants, readAs: index.surface.get(near[0]!.term) ?? near[0]!.term };
}

/**
 * A word no tool writes that is two the index knows, run together ("hangup", "workitem"), as those
 * words; a stopword half ("up") is dropped, as it would be written apart. A parameter's name that runs
 * it together (`hangupBinUrl`) does not count as writing it. Anything else, unchanged.
 */
function splitCompound(index: ToolIndex, word: string): string[] {
  if (word.length < 5 || index.spoken.has(stem(word))) return [word];
  for (let i = 2; i <= word.length - 2; i++) {
    const halves = [word.slice(0, i), word.slice(i)];
    const known = halves.filter((h) => index.postings.has(stem(h)));
    if (known.length && halves.every((h) => known.includes(h) || STOPWORDS.has(h))) return known;
  }
  return [word];
}

export interface SearchOptions {
  /** A product prefix (`fennec`) to search within. */
  prefix?: string;
  limit: number;
}

export interface SearchResult {
  tools: IndexableTool[];
  /** Query words read as another word (a typo), as [typed, read as], to say so beside the results. */
  readAs: Array<[string, string]>;
}

/**
 * The tools that best match a query, best first. BM25 over the weighted fields, each query word
 * scoring the best of its variants (itself, a synonym, a completion or a near spelling) so an
 * expansion never counts twice; then a tool matching more of the query's words ranks above one
 * matching fewer, a query naming a tool's whole name or its app lifts it, and an exact tool name
 * always comes first. A query of only stopwords or words with no near match finds nothing.
 */
export function search(index: ToolIndex, query: string, opts: SearchOptions): SearchResult {
  const inScope = (doc: number) => !opts.prefix || index.tools[doc]!.name.startsWith(`${opts.prefix}_`);
  const pinned = index.byName.get(query.trim().toLowerCase());
  const phrased = PHRASES.reduce((q, [phrase, meaning]) => q.replace(phrase, ` ${meaning} `), query.toLowerCase());
  // A number ("40k", a phone number) says which record, never which tool.
  const typed = [
    ...new Map(
      words(phrased)
        .filter((w) => !/^\d+$/.test(w))
        .flatMap((w) => splitCompound(index, w))
        .map((w) => [stem(w), w]),
    ).entries(),
  ];
  const n = index.tools.length;
  const readAs: Array<[string, string]> = [];

  const total = new Map<number, number>();
  const matched = new Map<number, number>();
  const reached = new Set<string>();
  const apps = new Map(
    Object.keys(PRODUCT_WORDS).flatMap((p) => [p, ...tokens(APP_NAMES[p] ?? "")].map((w) => [stem(w), p] as const)),
  );
  const named = new Set<string>();
  const expanded = typed.map(([word, written]) => {
    const found = variantsOf(index, word);
    if (found.readAs) readAs.push([written, found.readAs]);
    // An app named in the query, spelled right or read from a typo ("fenec" is fennec).
    const app = apps.get(word) ?? (found.readAs ? apps.get(stem(found.readAs)) : undefined);
    if (app) named.add(app);
    return { app, variants: found.variants };
  });
  // A word naming an app says where to look, not what to do: it lifts that app's tools below, and is
  // matched as a word only when the query has nothing else ("fennec" alone).
  const onlyApps = !expanded.some((e) => !e.app);
  const scoring = onlyApps ? expanded : expanded.filter((e) => !e.app);
  // A query of nothing but app names ("fennec") asks for those apps' tools, not tools that mention them.
  const inApps = (doc: number) => !onlyApps || named.has(index.tools[doc]!.name.split("_", 1)[0]!);
  for (const { variants } of scoring) {
    const best = new Map<number, number>();
    for (const { term, weight } of variants) {
      reached.add(term);
      const list = index.postings.get(term)!;
      const idf = Math.log(1 + (n - list.length + 0.5) / (list.length + 0.5));
      for (const [doc, tf] of list) {
        if (!inScope(doc) || !inApps(doc)) continue;
        const s = (weight * idf * tf * (K1 + 1)) / (tf + K1 * (1 - B + (B * index.len[doc]!) / index.avgLen));
        if (s > (best.get(doc) ?? 0)) best.set(doc, s);
      }
    }
    for (const [doc, s] of best) {
      total.set(doc, (total.get(doc) ?? 0) + s);
      matched.set(doc, (matched.get(doc) ?? 0) + 1);
    }
  }

  // An app named beside access ("access to Corsac") also lifts Admin; each word of what an app is for lifts it a little.
  const boosts = new Map<string, number>([...named].map((app) => [app, NAMED_APP_BOOST]));
  if (named.size && !named.has(ACCESS_APP) && typed.some(([w]) => ACCESS_TERMS.has(w))) boosts.set(ACCESS_APP, NAMED_APP_BOOST);
  const domainHits = new Map<string, number>();
  for (const term of reached) for (const app of DOMAIN.get(term) ?? []) domainHits.set(app, (domainHits.get(app) ?? 0) + 1);
  for (const [app, count] of domainHits) boosts.set(app, (boosts.get(app) ?? 1) * Math.min(DOMAIN_MAX, 1 + DOMAIN_BOOST * count));
  const asking = query.toLowerCase().split(/[^a-z]+/).some((w) => ASKING.has(w));

  const scored: Array<{ doc: number; score: number }> = [];
  for (const [doc, raw] of total) {
    const tool = index.tools[doc]!;
    if (tool === pinned) continue;
    let score = raw * (0.5 + (0.5 * matched.get(doc)!) / scoring.length);
    const name = index.nameTerms[doc]!;
    if (name.length > 0 && name.every((t) => reached.has(t))) score *= WHOLE_NAME_BOOST;
    if (name.length > 0) score *= 1 + (NAME_COVER * name.filter((t) => reached.has(t)).length) / name.length;
    score *= Math.max(boosts.get(tool.name.split("_", 1)[0]!) ?? 1, name.some((t) => named.has(apps.get(t) ?? "")) ? NAMED_APP_BOOST : 1);
    if (asking && index.reads[doc]) score *= ASKING_BOOST;
    scored.push({ doc, score });
  }
  scored.sort((a, b) => b.score - a.score || index.tools[a.doc]!.name.localeCompare(index.tools[b.doc]!.name));
  const hits = scored.map((s) => index.tools[s.doc]!);
  const first = pinned && (!opts.prefix || pinned.name.startsWith(`${opts.prefix}_`)) ? [pinned] : [];
  return { tools: [...first, ...hits].slice(0, opts.limit), readAs };
}

/** The ranked tools alone. */
export const searchTools = (index: ToolIndex, query: string, opts: SearchOptions): IndexableTool[] => search(index, query, opts).tools;

/** Built indexes kept between requests, keyed by what they index; a handful of distinct listings at once. */
const INDEX_CACHE_MAX = 32;
const indexCache = new Map<string, ToolIndex>();

/** FNV-1a over what the index reads of a listing (names, words, parameters and their values, read-only hints): what changes the index changes the key. */
function fingerprint(tools: readonly IndexableTool[]): string {
  let h = 0x811c9dc5;
  const feed = (s: string) => {
    for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
    h = Math.imul(h ^ 0x1f, 0x01000193);
  };
  for (const t of tools) {
    feed(t.name);
    feed(str(t.title));
    feed(str(t.description));
    for (const [k, p] of Object.entries(propertiesOf(t.inputSchema))) {
      feed(k);
      feed(str(p.description));
      feed(valuesOf(p));
    }
    feed(String((t.annotations as { readOnlyHint?: unknown } | undefined)?.readOnlyHint));
  }
  return `${tools.length}:${(h >>> 0).toString(36)}`;
}

/**
 * The index for a listing, built once and reused while the listing is unchanged: every person whose
 * connection reaches the same tools shares one, and a person's next search skips the build. A listing
 * that changes (a deploy, a grant, a narrowed connection) is a new key; the oldest key goes when full.
 */
export function cachedIndex(tools: readonly IndexableTool[]): ToolIndex {
  const key = fingerprint(tools);
  const hit = indexCache.get(key);
  if (hit) {
    indexCache.delete(key);
    indexCache.set(key, hit);
    return hit;
  }
  const built = buildIndex(tools);
  if (indexCache.size >= INDEX_CACHE_MAX) indexCache.delete(indexCache.keys().next().value!);
  indexCache.set(key, built);
  return built;
}

/**
 * What `foxden_search` asks of each app that has a text search: the tool, read-only in its product,
 * and the arguments a query and a per-app limit become. One row per app, and every app in the suite
 * has one: Pampas by form name or key (its response search needs a form), Cape by a call's number,
 * contact, line or agent (never its transcript), Admin by a person's name or email (only an
 * administrator reaches it; an app a person does not reach is skipped). Every tool and parameter
 * must match the products' committed contracts.
 */
export const SEARCH_TARGETS: ReadonlyArray<{ tool: string; args: (query: string, limit: number) => Record<string, unknown> }> = [
  { tool: "fennec_search_records", args: (query, limit) => ({ query, limit }) },
  { tool: "arctic_search_meetings", args: (query, limit) => ({ query, limit }) },
  { tool: "corsac_search_documents", args: (query, limit) => ({ query, limit }) },
  { tool: "library_search", args: (query, limit) => ({ query, limit }) },
  { tool: "pulse_list_work_items", args: (query, limit) => ({ query, limit, compact: true }) },
  { tool: "culpeo_list_conversations", args: (search) => ({ search }) },
  { tool: "pampas_list_forms", args: (query, limit) => ({ query, limit }) },
  { tool: "cape_list_calls", args: (query, limit) => ({ query, limit }) },
  { tool: "admin_list_people", args: (query, limit) => ({ query, limit }) },
];
