/**
 * The suite graph (Library phase 4, design §7.6): a Library page links to a Fennec deal, an Arctic meeting or a
 * Corsac document by id, and Library asks the product, as the person reading, which of those records that person
 * may see. Pure: no I/O, no environment. One contract with four owners, imported at every end:
 *
 * - **The link form** is `[[fennec:deal/dl_…|Apex Rigging]]`: a product's prefix, the record's type and its id,
 *   then the title the author chose. {@link parseSuiteTarget} reads the target, {@link suiteTarget} writes it, and
 *   {@link recordPath} is the address on the product's own origin when nothing else is known. A name typed by hand
 *   (`[[fennec:Apex Rigging]]`) is not a record: it stays an unresolved link until an editor chooses the record.
 * - **Two operations on each product's {@link SUITE_READ_PATH}:** `find` (a few records by a query, for the
 *   picker) and `may_see` (which of these records may this person see). A ref left out of the answer is a no, so
 *   Library never learns why, and {@link readSuiteAnswer} reads anything it cannot parse as "nothing visible".
 * - **The bearer is a reader-bound token** (`../auth/reader-token.ts`) that Codefox Admin mints for one person,
 *   one product and one operation, with `read_token.mint`, asked by Library's server and signed with
 *   Library's feed secret over `signedGatewayPayload`, as the AI gateway is.
 * - **The grant table** ({@link SUITE_READ_GRANTS}) is the whole grant: which product may ask which operations of
 *   which products. A third operation or another requester is one reviewed line there plus its leak tests. Admin
 *   mints nothing outside it, and every target's verifier refuses a token outside it (`../auth/reader-token.ts`).
 * - **Material** (design §7.1): a third operation, `material`, answers one call, meeting or page as
 *   the person may see it now (its lines, speakers and summary), and a find of material may ask by `since` as well
 *   as by title. Its records are {@link SUITE_MATERIAL_TYPES}, kept apart from the link form's
 *   {@link SUITE_RECORD_TYPES}: nothing links to a call or a page through this contract, and Library's picker is
 *   untouched. The schemas for it are their own ({@link suiteMaterialRequestSchema}), so a product that answers
 *   only find and may_see parses exactly what it did.
 * - **A find record of a document may carry its pin** ({@link suitePinSchema}): the one version a Library room may
 *   show it by, and that version's SHA-256. Optional and additive, so an answer without one still parses; may_see
 *   never carries one ({@link readSuiteAnswer} and {@link buildSuiteReadAnswer} drop it).
 * - **Presence** ({@link SuitePresence}): reading a person's calls, meetings and pages needs that person, at the
 *   screen or by their own standing say-so. A requester whose grant says so ({@link presenceRequired}) names,
 *   with every mint call, who is there: the person's live suite session, their own tool call through the gateway, or
 *   nobody (unattended), which Admin answers only while the person keeps a standing grant for that requester. Its feed
 *   secret alone is never enough. Optional on the wire, so Library's calls parse exactly as they did.
 */

import { z } from "zod/v4";
import { boundedArray } from "../validation/bounded-array-v4.ts";
import { codeShapedId, type AppId } from "./events.ts";

export const SUITE_GRAPH_VERSION = 1 as const;

/** On each product's origin: find and may-see, with `Authorization: Bearer <reader-bound token>`. */
export const SUITE_READ_PATH = "/api/suite/read";

/** The header naming the app that signed a mint call (the AI gateway's own). */
export const SUITE_APP_HEADER = "x-codefox-app";

/** What a reader-bound token may be used for: one of these, named in the token and in the body. */
export const SUITE_READ_OPS = ["find", "may_see", "material"] as const;
export type SuiteReadOp = (typeof SUITE_READ_OPS)[number];

/** Every product a reader-bound token may be for: the graph's own, and the two only material is read from. */
export const SUITE_READ_TARGETS = [
  "fennec",
  "recall",
  "corsac",
  "cape",
  "library",
  "sechura",
] as const satisfies readonly AppId[];
export type SuiteReadTarget = (typeof SUITE_READ_TARGETS)[number];

/**
 * Who may ask Admin for a reader-bound token, for which operations, of which products: the whole grant. Library reads
 * titles and links of Fennec's, Arctic's and Corsac's records for the person looking at a page; a studio reads
 * the calls, meetings and pages a person may open in Arctic, Cape and Library, to draft from them as that person.
 *
 * `presence` is whether every mint call must say who is there ({@link SuitePresence}). A studio's must: it reads whole
 * transcripts, and its routines run with nobody at the screen. Library's never did and does not (titles and may-see
 * answers for the person looking at a page).
 *
 * `unattended: false` is a requester that reads only for a person at its screen: it has no routine, so nobody is
 * offered a standing grant for it ({@link STANDING_READ_REQUESTERS}) and an unattended ask of its is always refused.
 */
export const SUITE_READ_GRANTS = {
  library: {
    ops: ["find", "may_see"],
    apps: [
      "fennec",
      "recall",
      "corsac",
      "sechura",
    ],
    presence: false,
  },
  // A Support answer's source: the pages the manager at the screen may read in Library, and the text of the one chosen.
  communications: { ops: ["find", "material"], apps: ["library"], presence: true, unattended: false },
  growth: { ops: ["find", "material"], apps: ["recall", "cape", "library"], presence: true },
  // A record's Pages part: the pages the person at the screen may read in Library, and a few lines of one.
  sechura: { ops: ["find", "material"], apps: ["library"], presence: true, unattended: false },
} as const satisfies Partial<Record<AppId, { ops: readonly SuiteReadOp[]; apps: readonly SuiteReadTarget[]; presence: boolean; unattended?: false }>>;

/** Who may ask Admin for a reader-bound token. */
export const SUITE_READ_REQUESTERS = Object.keys(SUITE_READ_GRANTS) as Array<keyof typeof SUITE_READ_GRANTS>;
export type SuiteReadRequester = keyof typeof SUITE_READ_GRANTS;

/** Whether `requester` may read `op` of `app`'s records as a person: the one question every end asks. */
export function readGranted(requester: string, op: string, app: string): boolean {
  if (!Object.hasOwn(SUITE_READ_GRANTS, requester)) return false;
  const grant = SUITE_READ_GRANTS[requester as SuiteReadRequester] as { ops: readonly string[]; apps: readonly string[] };
  return grant.ops.includes(op) && grant.apps.includes(app);
}

/**
 * Whether `requester`'s mint calls must say who is there. Fails closed: only a requester the grant table names with
 * `presence: false` is let off, so anything else (a requester added later, a name that is not one) must.
 */
export function presenceRequired(requester: string): boolean {
  return !(Object.hasOwn(SUITE_READ_GRANTS, requester) && SUITE_READ_GRANTS[requester as SuiteReadRequester].presence === false);
}

/**
 * The products whose people may keep a standing grant for unattended reads: every requester that needs presence,
 * but one that never reads with nobody there (`unattended: false`).
 */
export const STANDING_READ_REQUESTERS = SUITE_READ_REQUESTERS.filter((r) => presenceRequired(r) && !("unattended" in SUITE_READ_GRANTS[r]));

/** The most records one find answers. */
export const SUITE_FIND_MAX = 20;
/** The most records one may-see asks about. */
export const SUITE_MAY_SEE_MAX = 500;
/** The most tokens one mint call asks for. */
export const SUITE_MINT_MAX_ASKS = 3;
/** The longest find query. */
export const SUITE_QUERY_MAX_CHARS = 200;

/** The prefix a link is written with, which is the product's name (`arctic`), not its app id (`recall`). */
export const SUITE_PREFIXES = [
  "fennec",
  "arctic",
  "corsac",
  "sechura",
] as const;
export type SuitePrefix = (typeof SUITE_PREFIXES)[number];

/** The products the graph reaches, by app id. */
export const SUITE_GRAPH_APPS = [
  "fennec",
  "recall",
  "corsac",
  "sechura",
] as const satisfies readonly AppId[];
export type SuiteGraphApp = (typeof SUITE_GRAPH_APPS)[number];

const APP_OF: Record<SuitePrefix, SuiteGraphApp> = {
  fennec: "fennec",
  arctic: "recall",
  corsac: "corsac",
  sechura: "sechura",
};
const PREFIX_OF: Record<SuiteGraphApp, SuitePrefix> = {
  fennec: "fennec",
  recall: "arctic",
  corsac: "corsac",
  sechura: "sechura",
};

export const appForPrefix = (prefix: SuitePrefix): SuiteGraphApp => APP_OF[prefix];
export const prefixForApp = (app: SuiteGraphApp): SuitePrefix => PREFIX_OF[app];
export const isSuitePrefix = (value: string): value is SuitePrefix => (SUITE_PREFIXES as readonly string[]).includes(value);
export const isSuiteGraphApp = (value: string): value is SuiteGraphApp => (SUITE_GRAPH_APPS as readonly string[]).includes(value);

interface RecordTypeSpec {
  /** The id's shape: its product's prefix, then what its id generator writes. */
  readonly id: RegExp;
  /** Where the record is on its product's origin, or null for one with no page of its own. */
  readonly path: ((id: string) => string) | null;
  /** Whether a page may link to it. A Fennec document is offered only by the room picker (WS9). */
  readonly linkable: boolean;
}

/**
 * Every record the graph knows, by product and type. Fennec's and Corsac's ids are a prefix and an opaque
 * alphanumeric tail (Fennec's time-sortable, Corsac's a nanoid); Arctic's meeting id is `m_` and twelve characters.
 */
export const SUITE_RECORD_TYPES = {
  fennec: {
    company: { id: /^cmp_[0-9A-Za-z]{1,64}$/, path: (id: string) => `/companies/${encodeURIComponent(id)}`, linkable: true },
    contact: { id: /^cnt_[0-9A-Za-z]{1,64}$/, path: (id: string) => `/contacts/${encodeURIComponent(id)}`, linkable: true },
    deal: { id: /^dl_[0-9A-Za-z]{1,64}$/, path: (id: string) => `/deals/${encodeURIComponent(id)}`, linkable: true },
    document: { id: /^dcm_[0-9A-Za-z]{1,64}$/, path: null, linkable: false },
  },
  recall: {
    meeting: { id: /^m_[0-9a-z]{12}$/, path: (id: string) => `/?meeting=${encodeURIComponent(id)}`, linkable: true },
  },
  corsac: {
    document: { id: /^doc_[0-9A-Za-z]{1,64}$/, path: (id: string) => `/documents/${encodeURIComponent(id)}`, linkable: true },
  },
  // A record's id is a UUID, written here without its hyphens (a wire ref holds none); its page takes them back.
  sechura: {
    record: { id: /^[0-9a-f]{32}$/, path: (id: string) => `/records/${id.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5")}`, linkable: true },
  },
} as const satisfies Record<SuiteGraphApp, Record<string, RecordTypeSpec>>;

/** One record in one product. */
export interface SuiteRecordRef {
  app: SuiteGraphApp;
  type: string;
  id: string;
}

function spec(app: SuiteGraphApp, type: string): RecordTypeSpec | null {
  const types = SUITE_RECORD_TYPES[app] as Record<string, RecordTypeSpec>;
  return Object.hasOwn(types, type) ? types[type]! : null;
}

/** The types a product has, in order. */
export const recordTypesOf = (app: SuiteGraphApp): string[] => Object.keys(SUITE_RECORD_TYPES[app]);

/** Whether `id` is the shape of a record of this type in this product. */
export function isRecordId(app: SuiteGraphApp, type: string, id: string): boolean {
  return spec(app, type)?.id.test(id) ?? false;
}

const TARGET = /^([a-z]+):([a-z]+)\/([^\s/#|[\]]+)$/;

/**
 * A link's target read as a record, or null: `fennec:deal/dl_…` (the target as a link stores it, the label
 * already split off), with a known prefix, a type a page may link to, and an id of that type's shape. A name
 * (`fennec:Apex Rigging`), a heading (`fennec:deal/dl_1#notes`) or a type the product does not have is not one.
 */
export function parseSuiteTarget(raw: string): SuiteRecordRef | null {
  const m = TARGET.exec(raw.trim());
  if (!m || !isSuitePrefix(m[1]!)) return null;
  const app = appForPrefix(m[1]);
  const s = spec(app, m[2]!);
  if (!s || !s.linkable || !s.id.test(m[3]!)) return null;
  return { app, type: m[2]!, id: m[3]! };
}

/** The target a link to this record stores: `fennec:deal/dl_…`. */
export function suiteTarget(ref: SuiteRecordRef): string {
  return `${prefixForApp(ref.app)}:${ref.type}/${ref.id}`;
}

/** The whole link the picker writes: `[[fennec:deal/dl_…|Apex Rigging]]`, the title kept to what a link can hold. */
export function suiteLink(ref: SuiteRecordRef, title: string): string {
  const shown = title.replace(/[[\]|\n\r]+/g, " ").replace(/\s+/g, " ").trim();
  return shown ? `[[${suiteTarget(ref)}|${shown}]]` : `[[${suiteTarget(ref)}]]`;
}

/** The record's address on its product's origin (append it to the origin), or null for one with no page. */
export function recordPath(ref: SuiteRecordRef): string | null {
  const s = spec(ref.app, ref.type);
  return s?.path ? s.path(ref.id) : null;
}

/** A record as one product names it on its own wire: `<type>/<id>`. */
export const recordRef = (ref: Pick<SuiteRecordRef, "type" | "id">): string => `${ref.type}/${ref.id}`;

/** A wire ref read for this product, or null when it is not one of its records' shape. */
export function parseRecordRef(app: SuiteGraphApp, raw: string): SuiteRecordRef | null {
  const slash = raw.indexOf("/");
  if (slash < 1) return null;
  const type = raw.slice(0, slash);
  const id = raw.slice(slash + 1);
  return isRecordId(app, type, id) ? { app, type, id } : null;
}

const v = z.literal(SUITE_GRAPH_VERSION);
const wireRef = z.string().min(3).max(140).regex(/^[a-z]+\/[0-9A-Za-z_]+$/, "record_ref_expected");
const typeName = z.string().min(1).max(40).regex(/^[a-z]+$/, "record_type_expected");

export const suiteFindRequestSchema = z
  .object({
    v,
    op: z.literal("find"),
    /** Matched against the records' titles; a `q` that is exactly a document's id finds that document (a pin's lookup). */
    q: z.string().trim().min(1).max(SUITE_QUERY_MAX_CHARS),
    /** The types wanted; every type the product has when absent. */
    types: boundedArray(typeName, 8, 1).optional(),
    limit: z.number().int().min(1).max(SUITE_FIND_MAX),
  })
  .strict();

export const suiteMaySeeRequestSchema = z
  .object({
    v,
    op: z.literal("may_see"),
    refs: boundedArray(wireRef, SUITE_MAY_SEE_MAX, 1),
  })
  .strict();

export const suiteReadRequestSchema = z.discriminatedUnion("op", [suiteFindRequestSchema, suiteMaySeeRequestSchema]);
export type SuiteFindRequest = z.infer<typeof suiteFindRequestSchema>;
export type SuiteMaySeeRequest = z.infer<typeof suiteMaySeeRequestSchema>;
export type SuiteReadRequest = z.infer<typeof suiteReadRequestSchema>;

const httpUrl = z
  .string()
  .url()
  .max(2000)
  .refine((u) => u.startsWith("https://") || u.startsWith("http://"), "http_url_expected");

/**
 * What a Library room pins a document by (rooms by reference, phase 4): one immutable version and its SHA-256, which
 * every view checks the bytes against. Fennec answers the version id of the document's latest version that may go
 * outside; Corsac no version, only its latest sealed revision's hash, once its timestamp revision is in. A product
 * answers none for a document that may not go to a room (yet), and Library refuses to add it.
 */
export const suitePinSchema = z
  .object({
    /** The version's id in the product (Fennec's); absent where the product has one version only (Corsac). */
    version: z.string().min(1).max(140).regex(/^[0-9A-Za-z_]+$/, "version_id_expected").optional(),
    sha256: z.string().regex(/^[a-f0-9]{64}$/, "sha256_hex_expected"),
  })
  .strict();

export type SuitePin = z.infer<typeof suitePinSchema>;

/** One record a product lets this person see, in its own words. */
export const suiteRecordSchema = z
  .object({
    ref: wireRef,
    /** The record's own title, as the product shows it. */
    title: z.string().trim().min(1).max(300),
    /** One line beside it: a deal's stage, a company's domain, a meeting's date. */
    detail: z.string().max(300).nullable(),
    /** The record on the product's origin. */
    url: httpUrl,
    /** Where the record is, in the product's words (Corsac: draft, out, completed, voided). */
    state: z.string().min(1).max(40).regex(/^[a-z_-]+$/).optional(),
    /** A document's pin, on a find record only ({@link suitePinSchema}). */
    pin: suitePinSchema.optional(),
    /** When it happened (a call, a meeting) or was last written (a page): on a find of material. */
    at: z.string().datetime({ offset: true }).optional(),
  })
  .strict()
  .refine((r) => !r.pin || r.ref.startsWith("document/"), "pin_on_document_only");

export type SuiteRecord = z.infer<typeof suiteRecordSchema>;

export const suiteReadAnswerSchema = z.object({ v, records: boundedArray(suiteRecordSchema, SUITE_MAY_SEE_MAX) }).strict();
export type SuiteReadAnswer = z.infer<typeof suiteReadAnswerSchema>;

/** A product's refusal of the call itself, as `{ error: <code> }` (an expired token, a body it cannot read). */
export const SUITE_READ_ERRORS = ["not_configured", "unauthorized", "invalid_body"] as const;
export type SuiteReadError = (typeof SUITE_READ_ERRORS)[number];

/** Whether each type and ref names this product's records. */
function fitsProduct(app: SuiteGraphApp, request: SuiteReadRequest): boolean {
  if (request.op === "find") return (request.types ?? []).every((t) => spec(app, t) !== null);
  return request.refs.every((r) => parseRecordRef(app, r) !== null);
}

/**
 * Only what was asked for: may_see's refs, find's types up to its limit. Anything else the product said is dropped,
 * and so is a pin on a may_see record: only find answers one.
 */
function keepAsked(app: SuiteGraphApp, request: SuiteReadRequest, records: readonly SuiteRecord[], origin?: string): SuiteRecord[] {
  const pinned = origin ? new URL(origin).origin : null;
  const ours = (r: SuiteRecord) => parseRecordRef(app, r.ref) !== null && (!pinned || new URL(r.url).origin === pinned);
  if (request.op === "may_see") {
    const asked = new Set(request.refs);
    const seen = new Set<string>();
    return records.filter((r) => ours(r) && asked.has(r.ref) && !seen.has(r.ref) && seen.add(r.ref)).map(({ pin: _pin, ...r }) => r);
  }
  const types = new Set(request.types ?? recordTypesOf(app));
  const seen = new Set<string>();
  return records.filter((r) => ours(r) && types.has(r.ref.slice(0, r.ref.indexOf("/"))) && !seen.has(r.ref) && seen.add(r.ref)).slice(0, request.limit);
}

// The product's side.

/** The request a product answers, or why not: a body it cannot read, or one naming records it does not have. */
export function parseSuiteReadRequest(raw: unknown, app: SuiteGraphApp): { ok: true; request: SuiteReadRequest } | { ok: false; error: "invalid_body" } {
  const parsed = suiteReadRequestSchema.safeParse(raw);
  return parsed.success && fitsProduct(app, parsed.data) ? { ok: true, request: parsed.data } : { ok: false, error: "invalid_body" };
}

/** The answer, stamped, holding only valid records of what was asked: a record that fails its schema is left out (a no). */
export function buildSuiteReadAnswer(app: SuiteGraphApp, request: SuiteReadRequest, records: readonly unknown[]): SuiteReadAnswer {
  const valid = records.flatMap((r) => {
    const parsed = suiteRecordSchema.safeParse(r);
    return parsed.success ? [parsed.data] : [];
  });
  return { v: SUITE_GRAPH_VERSION, records: keepAsked(app, request, valid) };
}

// Library's side.

/** A find, stamped and checked: at most {@link SUITE_FIND_MAX} records, of the types given or all of them. */
export function buildSuiteFind(input: { q: string; types?: readonly string[]; limit?: number }): SuiteFindRequest {
  return suiteFindRequestSchema.parse({ v: SUITE_GRAPH_VERSION, op: "find", q: input.q, ...(input.types ? { types: [...input.types] } : {}), limit: input.limit ?? SUITE_FIND_MAX });
}

/** A may-see, stamped and checked: each ref once, at most {@link SUITE_MAY_SEE_MAX}. */
export function buildSuiteMaySee(refs: ReadonlyArray<Pick<SuiteRecordRef, "type" | "id">>): SuiteMaySeeRequest {
  return suiteMaySeeRequestSchema.parse({ v: SUITE_GRAPH_VERSION, op: "may_see", refs: [...new Set(refs.map(recordRef))] });
}

/**
 * A product's answer as Library acts on it. Anything that does not parse is nothing visible, and of what does,
 * only records that were asked about (or, for find, of the types asked, up to the limit) are kept; with `origin`,
 * a record whose URL is not on the product's origin is left out too.
 */
export function readSuiteAnswer(raw: unknown, input: { app: SuiteGraphApp; request: SuiteReadRequest; origin?: string }): SuiteRecord[] {
  const parsed = suiteReadAnswerSchema.safeParse(raw);
  return parsed.success ? keepAsked(input.app, input.request, parsed.data.records, input.origin) : [];
}

const ask = z.object({ app: z.enum(SUITE_READ_TARGETS), op: z.enum(SUITE_READ_OPS) }).strict();

/** A compact JWS: a token Admin signed (a minted reader token, or the gateway's call token a requester was sent). */
const jws = z.string().min(20).max(8192).regex(/^eyJ[\w-]*\.[\w-]+\.[\w-]+$/);

/**
 * Who is there when a requester reads as the person, said with every mint call by a requester whose grant needs it
 * ({@link presenceRequired}):
 *
 * - `session`: the person is at the requester's screen, in a session that came from a suite sign-in. `sid` is Admin's
 *   suite session id the sign-in carried, which the product keeps on its session row (say,
 *   `sessions.codefox_sid`). Admin answers only while it signed this person into this requester through that `sid`,
 *   and the session has not ended or expired.
 * - `call`: the person is behind a tool call through the suite gateway. `token` is the suite call token Admin's
 *   gateway sent the requester for this call (the bearer its `/api/mcp` verified). Admin answers only for a token it
 *   signed, for this requester and this person, issued at most five minutes before.
 * - `unattended`: nobody is there (a routine). Admin answers only while the person keeps a standing grant for this
 *   requester, made on their own profile, and records every token in the person's own activity.
 */
export type SuitePresence = { kind: "session"; sid: string } | { kind: "call"; token: string } | { kind: "unattended" };

export const suitePresenceSchema: z.ZodType<SuitePresence> = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("session"), sid: z.string().min(16).max(128).regex(/^[A-Za-z0-9_-]+$/, "sid_expected") }).strict(),
  z.object({ kind: z.literal("call"), token: jws }).strict(),
  z.object({ kind: z.literal("unattended") }).strict(),
]);

export const suiteMintRequestSchema = z
  .object({
    v,
    /** The person in the requester (Library's user id), resolved by Admin through `app_identities`. */
    appUserId: codeShapedId(200),
    asks: boundedArray(ask, SUITE_MINT_MAX_ASKS, 1).refine((asks) => new Set(asks.map((a) => `${a.app}:${a.op}`)).size === asks.length, "asks_unique"),
    /** Who is there ({@link SuitePresence}); required by Admin of a requester that needs it, ignored for Library. */
    presence: suitePresenceSchema.optional(),
  })
  .strict();

export type SuiteMintRequest = z.infer<typeof suiteMintRequestSchema>;
export type SuiteMintAsk = z.infer<typeof ask>;

/** Why Admin will not mint one token. Never prose. */
export const SUITE_MINT_REFUSALS = [
  /** The person has no id in the requester or in the target. */
  "not_linked",
  /** No live grant to the requester or to the target. */
  "no_grant",
  "identity_suspended",
  "org_suspended",
  /** An app the person's organisation may not reach from its home organisation. */
  "cross_org_app",
  /** Too many tokens for this person just now. */
  "rate_limited",
  /** Admin did not answer, or its answer did not parse (Library's own reading, never Admin's). */
  "unavailable",
  /** A requester that must say who is there said nothing, or what it said did not verify (an ended session, a stale call). */
  "no_presence",
  /** Unattended, and the person keeps no live standing grant for this requester, or no longer holds what it rests on. */
  "no_standing_grant",
] as const;

export type SuiteMintRefusal = (typeof SUITE_MINT_REFUSALS)[number];

const minted = z.object({ app: z.enum(SUITE_READ_TARGETS), op: z.enum(SUITE_READ_OPS), token: jws }).strict();
const refused = z.object({ app: z.enum(SUITE_READ_TARGETS), op: z.enum(SUITE_READ_OPS), refused: z.enum(SUITE_MINT_REFUSALS) }).strict();

export const suiteMintAnswerSchema = z.object({ v, answers: boundedArray(z.union([minted, refused]), SUITE_MINT_MAX_ASKS) }).strict();
export type SuiteMintAnswer = z.infer<typeof suiteMintAnswerSchema>;
export type SuiteMintResult = { ok: true; token: string } | { ok: false; refused: SuiteMintRefusal };

/** Admin's refusals of the call itself, as `{ error: <code> }`. */
export const SUITE_MINT_ERRORS = ["not_configured", "unknown_app", "bad_timestamp", "stale_request", "bad_signature", "replayed", "invalid_body", "unknown_requester", "not_linked", "not_granted"] as const;
export type SuiteMintError = (typeof SUITE_MINT_ERRORS)[number];

const askKey = (a: SuiteMintAsk) => `${a.app}:${a.op}`;

// Admin's side.

/** The mint request Admin decides on, or `invalid_body`. Whether the requester may ask at all is the signature's and {@link SUITE_READ_GRANTS}'s. */
export function parseSuiteMintRequest(raw: unknown): { ok: true; request: SuiteMintRequest } | { ok: false; error: "invalid_body" } {
  const parsed = suiteMintRequestSchema.safeParse(raw);
  return parsed.success ? { ok: true, request: parsed.data } : { ok: false, error: "invalid_body" };
}

/** One answer per ask, in the ask's order: the token minted for it, or why not. */
export function buildSuiteMintAnswer(request: SuiteMintRequest, results: ReadonlyMap<string, SuiteMintResult> | ((ask: SuiteMintAsk) => SuiteMintResult)): SuiteMintAnswer {
  const of = typeof results === "function" ? results : (a: SuiteMintAsk) => results.get(askKey(a)) ?? { ok: false as const, refused: "unavailable" as const };
  return suiteMintAnswerSchema.parse({
    v: SUITE_GRAPH_VERSION,
    answers: request.asks.map((a) => {
      const r = of(a);
      return r.ok ? { ...a, token: r.token } : { ...a, refused: r.refused };
    }),
  });
}

// Library's side.

/** The mint request, stamped and checked, with who is there when the requester says ({@link SuitePresence}). */
export function buildSuiteMintRequest(input: { appUserId: string; asks: readonly SuiteMintAsk[]; presence?: SuitePresence }): SuiteMintRequest {
  return suiteMintRequestSchema.parse({
    v: SUITE_GRAPH_VERSION,
    appUserId: input.appUserId,
    asks: input.asks.map((a) => ({ app: a.app, op: a.op })),
    ...(input.presence ? { presence: input.presence } : {}),
  });
}

/**
 * Admin's answer as Library acts on it, one result per ask: a token for an ask Admin answered with one, and
 * otherwise a refusal. Anything that does not parse refuses every ask as `unavailable`; an answer for something
 * not asked is ignored.
 */
export function readSuiteMintAnswer(raw: unknown, request: SuiteMintRequest): Map<string, SuiteMintResult> {
  const out = new Map<string, SuiteMintResult>(request.asks.map((a) => [askKey(a), { ok: false, refused: "unavailable" }]));
  const parsed = suiteMintAnswerSchema.safeParse(raw);
  if (!parsed.success) return out;
  for (const a of parsed.data.answers) {
    const k = askKey(a);
    if (!out.has(k) || (out.get(k) as SuiteMintResult).ok) continue;
    out.set(k, "token" in a ? { ok: true, token: a.token } : { ok: false, refused: a.refused });
  }
  return out;
}

/** The key {@link readSuiteMintAnswer}'s map is read by. */
export const suiteMintKey = (app: SuiteReadTarget, op: SuiteReadOp): string => `${app}:${op}`;

// Material (design §7.1): one call, meeting or page as the person may see it now.

/**
 * Every record material is read from, by product and type: Arctic's meetings (the graph's own), Cape's calls and
 * Library's pages. Apart from {@link SUITE_RECORD_TYPES}, which is the link form's: nothing links to these through
 * this contract, and Library's picker, which reads that list, is unchanged.
 */
export const SUITE_MATERIAL_TYPES = {
  recall: { meeting: SUITE_RECORD_TYPES.recall.meeting.id },
  cape: { call: /^int_[0-9A-Za-z]{1,64}$/ },
  library: { page: /^pge_[0-9A-Za-z]{1,64}$/ },
} as const satisfies Partial<Record<SuiteReadTarget, Record<string, RegExp>>>;
export type SuiteMaterialApp = keyof typeof SUITE_MATERIAL_TYPES;
export const isSuiteMaterialApp = (value: string): value is SuiteMaterialApp => Object.hasOwn(SUITE_MATERIAL_TYPES, value);

/** The kind of material each type is. */
export const MATERIAL_KIND = { meeting: "meeting", call: "call", page: "page" } as const;
/** A material ref read for this product (`call/int_…`), or null when it is not one of its types' shape. */
export function parseMaterialRef(app: SuiteMaterialApp, raw: string): { type: string; id: string } | null {
  const slash = raw.indexOf("/");
  if (slash < 1) return null;
  const type = raw.slice(0, slash);
  const id = raw.slice(slash + 1);
  const types = SUITE_MATERIAL_TYPES[app] as Record<string, RegExp>;
  return Object.hasOwn(types, type) && types[type]!.test(id) ? { type, id } : null;
}

export const SUITE_MATERIAL_LIMITS = { title: 200, summary: 20, summaryChars: 500, speakers: 30, name: 120, lines: 1500, lineChars: 2000, totalChars: 60_000 } as const;

/** A find of material: by title (`q`), by time (`since`, an instant), or both; newest first. */
export const suiteMaterialFindRequestSchema = z
  .object({
    v,
    op: z.literal("find"),
    q: z.string().trim().min(1).max(SUITE_QUERY_MAX_CHARS).optional(),
    since: z.string().datetime({ offset: true }).optional(),
    types: boundedArray(typeName, 8, 1).optional(),
    limit: z.number().int().min(1).max(SUITE_FIND_MAX),
  })
  .strict()
  .refine((r) => r.q !== undefined || r.since !== undefined, "q_or_since");

/** One piece of material, by its ref (`meeting/m_…`, `call/int_…`, `page/pge_…`). */
export const suiteMaterialReadRequestSchema = z.object({ v, op: z.literal("material"), ref: wireRef }).strict();

export const suiteMaterialRequestSchema = z.union([suiteMaterialFindRequestSchema, suiteMaterialReadRequestSchema]);
export type SuiteMaterialFindRequest = z.infer<typeof suiteMaterialFindRequestSchema>;
export type SuiteMaterialReadRequest = z.infer<typeof suiteMaterialReadRequestSchema>;
export type SuiteMaterialRequest = z.infer<typeof suiteMaterialRequestSchema>;

const L = SUITE_MATERIAL_LIMITS;
const speakerId = z.string().regex(/^s([1-9]|[12][0-9]|30)$/, "speaker_id_expected");

/**
 * One piece of material as the person may see it: what a product answers. Its lines are the call's or meeting's
 * transcript (each by a speaker of the answer's own, s1 to s30) or the page's paragraphs (no speaker); a speaker's
 * `side` is the product's knowledge of who they are (`ours`: the company's own; `outside`; `unknown`). A page holding
 * words written outside the company says so (`outside_words`), and a product that cut lines to fit says so (`cut`).
 */
export const suiteMaterialSchema = z
  .object({
    ref: wireRef,
    kind: z.enum(["call", "meeting", "page"]),
    title: z.string().trim().min(1).max(L.title),
    at: z.string().datetime({ offset: true }),
    url: httpUrl,
    summary: boundedArray(z.string().max(L.summaryChars), L.summary),
    speakers: boundedArray(
      z
        .object({
          id: speakerId,
          name: z.string().trim().min(1).max(L.name),
          email: z.string().email().max(320).optional(),
          company: z.string().trim().min(1).max(L.name).optional(),
          side: z.enum(["outside", "ours", "unknown"]),
        })
        .strict(),
      L.speakers,
    ),
    lines: boundedArray(z.object({ n: z.number().int().min(0).max(1_000_000), speaker: speakerId.optional(), t: z.number().min(0).max(1_000_000).optional(), text: z.string().max(L.lineChars) }).strict(), L.lines),
    outside_words: z.boolean(),
    cut: z.boolean(),
  })
  .strict()
  .refine((m) => m.lines.reduce((n, l) => n + l.text.length, 0) <= L.totalChars, "too_long")
  .refine((m) => m.lines.every((l) => l.speaker === undefined || m.speakers.some((s) => s.id === l.speaker)), "unknown_speaker")
  .refine((m) => new Set(m.speakers.map((s) => s.id)).size === m.speakers.length, "speakers_unique");

export type SuiteMaterial = z.infer<typeof suiteMaterialSchema>;

/** A material read's answer: the material, or null for "not visible or not found", never why. */
export const suiteMaterialAnswerSchema = z.object({ v, material: suiteMaterialSchema.nullable() }).strict();
export type SuiteMaterialAnswer = z.infer<typeof suiteMaterialAnswerSchema>;

/** A material request a product answers, or why not: a body it cannot read, or one naming records it does not have. */
export function parseSuiteMaterialRequest(raw: unknown, app: SuiteMaterialApp): { ok: true; request: SuiteMaterialRequest } | { ok: false; error: "invalid_body" } {
  const parsed = suiteMaterialRequestSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, error: "invalid_body" };
  const r = parsed.data;
  const fits = r.op === "material" ? parseMaterialRef(app, r.ref) !== null : (r.types ?? []).every((t) => Object.hasOwn(SUITE_MATERIAL_TYPES[app], t));
  return fits ? { ok: true, request: r } : { ok: false, error: "invalid_body" };
}

/** Only what was asked: records of the asked types (or all of the product's), each once, up to the limit, on its origin. */
function keepMaterialFound(app: SuiteMaterialApp, request: SuiteMaterialFindRequest, records: readonly SuiteRecord[], origin?: string): SuiteRecord[] {
  const pinned = origin ? new URL(origin).origin : null;
  const types = new Set(request.types ?? Object.keys(SUITE_MATERIAL_TYPES[app]));
  const seen = new Set<string>();
  return records
    .filter((r) => {
      const ref = parseMaterialRef(app, r.ref);
      return ref !== null && types.has(ref.type) && (!pinned || new URL(r.url).origin === pinned) && !seen.has(r.ref) && Boolean(seen.add(r.ref));
    })
    .map(({ pin: _pin, ...r }) => r)
    .slice(0, request.limit);
}

/** A material find's answer, stamped, holding only valid records of what was asked (a record that fails is a no). */
export function buildSuiteMaterialFindAnswer(app: SuiteMaterialApp, request: SuiteMaterialFindRequest, records: readonly unknown[]): SuiteReadAnswer {
  const valid = records.flatMap((r) => {
    const parsed = suiteRecordSchema.safeParse(r);
    return parsed.success ? [parsed.data] : [];
  });
  return { v: SUITE_GRAPH_VERSION, records: keepMaterialFound(app, request, valid) };
}

/** A material read's answer, stamped: the material when it is valid and is the record asked for, else null. */
export function buildSuiteMaterialAnswer(request: SuiteMaterialReadRequest, material: unknown): SuiteMaterialAnswer {
  const parsed = material === null ? null : suiteMaterialSchema.safeParse(material);
  return { v: SUITE_GRAPH_VERSION, material: parsed?.success && parsed.data.ref === request.ref ? parsed.data : null };
}

// The asker's side.

/** A find of material, stamped and checked. */
export function buildSuiteMaterialFind(input: { q?: string; since?: string; types?: readonly string[]; limit?: number }): SuiteMaterialFindRequest {
  return suiteMaterialFindRequestSchema.parse({
    v: SUITE_GRAPH_VERSION,
    op: "find",
    ...(input.q ? { q: input.q } : {}),
    ...(input.since ? { since: input.since } : {}),
    ...(input.types ? { types: [...input.types] } : {}),
    limit: input.limit ?? SUITE_FIND_MAX,
  });
}

/** A material read, stamped and checked. */
export function buildSuiteMaterialRead(ref: string): SuiteMaterialReadRequest {
  return suiteMaterialReadRequestSchema.parse({ v: SUITE_GRAPH_VERSION, op: "material", ref });
}

/** A material find's answer as the asker acts on it: anything unparsable is nothing visible. */
export function readSuiteMaterialFind(raw: unknown, input: { app: SuiteMaterialApp; request: SuiteMaterialFindRequest; origin?: string }): SuiteRecord[] {
  const parsed = suiteReadAnswerSchema.safeParse(raw);
  return parsed.success ? keepMaterialFound(input.app, input.request, parsed.data.records, input.origin) : [];
}

/**
 * A material read's answer as the asker acts on it: the material when it parses, is the record asked for, and (with
 * `origin`) lives on the product's origin; otherwise null, which is nothing visible.
 */
export function readSuiteMaterial(raw: unknown, input: { app: SuiteMaterialApp; request: SuiteMaterialReadRequest; origin?: string }): SuiteMaterial | null {
  const parsed = suiteMaterialAnswerSchema.safeParse(raw);
  if (!parsed.success || !parsed.data.material) return null;
  const m = parsed.data.material;
  if (m.ref !== input.request.ref || !parseMaterialRef(input.app, m.ref)) return null;
  if (input.origin && new URL(m.url).origin !== new URL(input.origin).origin) return null;
  return m;
}
