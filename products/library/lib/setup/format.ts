/**
 * The setup file (`library-setup`, build phase release 6, item 1): an install's configuration as one
 * file, so a company keeps it in review and applies it to an empty install or to its own again. Modelled on Fennec's
 * `fennec-setup` (products/crm/src/modules/setup/service.ts): the same shape and the same rules, Library's own parts.
 *
 * - **Keyed by what never changes.** A space type by its key, a space by its slug (a linked one by its record too),
 *   a template by its space and its page key (or its title), a room preset by its kind, a product's links by the name
 *   a link writes (`fennec`, `arctic`, `corsac`), a person by their sign-in address. Never a row id, so a file taken
 *   on one install applies to another.
 * - **Configuration only.** No people, roles or members, no keys, tokens or secrets (a mirror's deploy key and webhook
 *   secret stay on the install), no pages but templates, no rooms, visits or history.
 * - **Versioned.** `format` and `version` say what it is; a file this Library cannot read is refused with why, and
 *   nothing changes.
 */
import { z } from "zod/v3";
import { isVisibility, type Visibility } from "@codefox/shared/access";
import { FILING_SOURCES, type FilingSource } from "@codefox/shared/contracts/library-filing.ts";
import { SUITE_PREFIXES } from "@codefox/shared/contracts/suite-graph.ts";
import { BRAIN_CAPABILITIES, checkOptions, MAX_RUN_CAP, type BrainCapability } from "@/lib/brain/settings";
import { PAGE_KEY } from "@/lib/pages/keys";
import type { RoomPreset } from "@/lib/db/schema";
import { isOwnKind, MAX_OWN_ROOM_TYPES } from "@/lib/rooms/room-type-words";
import { PRESETS } from "@/lib/rooms/rooms";
import { PAPERS, LOGO_TYPES } from "@/lib/render/brand";
import { COLLABORATION_FROM, REVIEW_ASKS } from "@/lib/spaces/collaboration";
import { AGENT_REACHES, COLLECTION_COLUMNS, LEGACY_KINDS, LINK_MENTIONS, SPACE_LINK_TARGETS } from "@/lib/spaces/types";
import { TEMPLATE_SCOPES } from "@/lib/templates/mark";
import { EMAIL_WHENS, MAX_OVERDUE_DAYS, WAITING_EVERY } from "@/lib/notifications/defaults";
import { TOPICS } from "@/lib/notifications/topics";

export const SETUP_FORMAT = "library-setup";
/** The version this Library writes and reads. A newer file is refused, saying so; an older one would be read through here. */
export const SETUP_VERSION = 1;

/** A setup refused: the words say what is wrong with the file, and nothing was changed. */
export class SetupRefusal extends Error {}

/** Who reads a space: one of the suite's three rungs, never restated here (`@codefox/shared/access`). */
const visibility = z.custom<Visibility>((v) => isVisibility(v), "a visibility is org, admins or private");
const slug = z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/, "a slug is lower case letters, digits and hyphens");
const typeKey = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/, "a type's key is a short slug");
const name = (max: number) => z.string().min(1).max(max);
const opt = <T extends z.ZodTypeAny>(t: T) => t.nullable().default(null);

/** A page a setup names (a room preset's NDA, a type's starting template): its space and its key, else its title. */
const pageRef = z.object({ space: slug, key: opt(z.string().regex(PAGE_KEY)), title: name(200) }).strict();

/** A space type as Settings, Space types defines it (lib/spaces/types.ts), every field. */
const spaceType = z
  .object({
    key: typeKey,
    singular: name(40),
    plural: name(40),
    position: z.number().int(),
    railCap: opt(z.number().int().min(1).max(50)),
    goLetters: z.boolean(),
    look: z.enum(["face", "icon", "emoji"]),
    icon: opt(z.string().max(40)),
    emoji: opt(z.string().max(16)),
    link: opt(z.enum(SPACE_LINK_TARGETS.map((t) => `${t.app}:${t.recordType}`) as [string, ...string[]])),
    holdsRooms: z.boolean(),
    outsideSharing: z.boolean(),
    forOneParty: z.boolean(),
    defaultVisibility: visibility,
    graphSlot: z.number().int().min(0).max(3),
    columns: z.array(z.enum(COLLECTION_COLUMNS)),
    legacyKind: opt(z.enum(LEGACY_KINDS)),
    agents: z.enum(AGENT_REACHES),
    // Release 5 (0062). Both are left out of a file written before it, and a field left out leaves the install's own
    // as it is; neither lets AI do more, so neither is skipped over MCP.
    // - The organisation template every new space of the type starts from (`space_types.starting_template_id`), by its
    //   space and its page's key, else its title, as `templates` are keyed and never by its id; null for none. Set after
    //   `templates`, since the template it names may arrive with the file.
    startingTemplate: pageRef.nullable().optional(),
    // - How many days a page of its spaces may go unchanged and unreviewed before lint calls it stale
    //   (`space_types.stale_after_days`). Null is unset, which reads as 180 and stays null in an export, so a file never
    //   pins today's default; applying null leaves the install's own.
    staleAfterDays: z.number().int().min(1).max(3650).nullable().optional(),
    // 0077: the organisation template every space of the type follows as its instructions for agents, unless the space
    // has its own page, named and set as `startingTemplate` is; null for none, and left out of a file written before it.
    // It lets AI do nothing more, so it is not skipped over MCP.
    instructions: pageRef.nullable().optional(),
    // 0079: what a save_page or edit_page over MCP does with known pages its text names without a link, when the call
    // does not say (`space_types.link_mentions`). Null is unset, which reads as "suggest" and stays null in an export, so
    // a file never pins today's default; applying null leaves the install's own. "on" lets AI change more text, so over
    // MCP raising a type that exists to it is skipped for a person, as `agents` is.
    linkMentions: z.enum(LINK_MENTIONS).nullable().optional(),
  })
  .strict();

/** What a mirrored space follows (§5.7), never its credential or its webhook secret. */
const mirror = z
  .object({
    repository: name(500),
    branch: name(200),
    paths: z.array(name(500)).min(1).max(100),
  })
  .strict();

/** A shared or mirrored space and its settings: its managers' and its admins'. */
const space = z
  .object({
    slug,
    name: name(80),
    kind: z.enum(["shared", "mirrored"]),
    type: typeKey,
    visibility,
    /** The record its type links to (a Fennec company's id), or null. */
    linkedRecord: opt(name(200)),
    icon: opt(z.string().max(40)),
    emoji: opt(z.string().max(16)),
    hue: opt(z.string().max(20)),
    graphColour: opt(z.number().int().min(0).max(3)),
    uploadQuotaMb: opt(z.number().int().min(0).max(100_000_000)),
    allowOutsideSharing: z.boolean(),
    commentsFrom: z.enum(COLLABORATION_FROM),
    suggestionsFrom: z.enum(COLLABORATION_FROM),
    reviewAsks: z.enum(REVIEW_ASKS),
    offerOrganisationTemplates: z.boolean(),
    askReads: z.boolean(),
    aiWritesDirectly: z.boolean(),
    roomsMayShow: z.boolean(),
    /** The product whose filed documents it holds (0042), at most one space per product; absent in a file that never had one. */
    suiteApp: opt(z.enum(FILING_SOURCES as [FilingSource, ...FilingSource[]])),
    mirror: opt(mirror),
    // 0052: whether its pages go to the embedding model for hybrid search, as its managers set it (`spaces.hybrid_search`).
    // Null is unset, which reads as on and stays null in an export, so a file never pins today's default; applying null
    // (or a file written before it, which has none) leaves the install's own. On lets AI read more, so over MCP it is
    // skipped for a person, as `askReads` is.
    hybridSearch: z.boolean().nullable().optional(),
  })
  .strict();

/** A page of a template: a doc's text, and the pages inside it. A file or an artifact is not carried. */
export interface TemplatePage {
  title: string;
  key: string | null;
  folder: boolean;
  markdown: string;
  pages: TemplatePage[];
}
const templatePage: z.ZodType<TemplatePage, z.ZodTypeDef, unknown> = z.lazy(() =>
  z
    .object({
      title: name(200),
      key: opt(z.string().regex(PAGE_KEY, "a page key is 1 to 100 of a-z 0-9 . _ : / -")),
      folder: z.boolean().default(false),
      markdown: z.string().max(2_000_000),
      pages: z.array(templatePage).max(200).default([]),
    })
    .strict(),
);

/** A template (§7.2): its space, whom it is for, and its pages. `active: false` marks it archived: its page stays, no longer a template. */
const template = z
  .object({
    space: slug,
    scope: z.enum(TEMPLATE_SCOPES),
    active: z.boolean().default(true),
    page: templatePage,
  })
  .strict();

/**
 * A room type (§11.2; 0098): one of the four every organisation is given, or one of its own, named by its kind (`own-`
 * and its id, which travels with the file). Its NDA is named by its space and its page (key, else title), never carried.
 * `hidden` (not offered to new rooms) and `usual` (new rooms start from it) are left as they are when the file does
 * not say; only `usual: true` is applied, since one type is always the usual one.
 */
const roomPreset = z
  .object({
    kind: z.string().refine((k): k is RoomPreset => (PRESETS as readonly string[]).includes(k) || isOwnKind(k), "a room type's kind is deal, diligence, investor, custom, or one of the organisation's own (own-...)"),
    name: name(80),
    description: opt(z.string().max(300)),
    verifyEveryVisit: z.boolean(),
    downloads: z.boolean(),
    watermark: z.boolean(),
    print: z.boolean(),
    expiryDays: opt(z.number().int().min(1).max(3650)),
    retentionDays: opt(z.number().int().min(1).max(3650)),
    terms: opt(pageRef),
    hidden: z.boolean().optional(),
    usual: z.boolean().optional(),
  })
  .strict();

const brand = z
  .object({
    name: opt(z.string().max(120)),
    accent: opt(z.string().regex(/^#[0-9a-f]{6}$/, "an accent is #rrggbb")),
    paper: z.enum(PAPERS as [string, ...string[]]),
    /** The logo's bytes, base64, and what they are; a logo is configuration, small and checked again when applied. */
    logo: opt(z.object({ type: z.enum(LOGO_TYPES as [string, ...string[]]), base64: z.string().max(4_000_000) }).strict()),
  })
  .strict();

const notices = z
  .object({
    digestHour: opt(z.number().int().min(0).max(23)),
    timeZone: opt(z.string().min(1).max(64)),
    topics: z.record(z.enum(TOPICS), z.object({ inbox: z.boolean(), email: z.enum(EMAIL_WHENS) }).strict()).default({}),
    /** How often everyone is told what waits for them to review, and the days before an item is marked as waiting long (0082). */
    waitingEvery: opt(z.enum(WAITING_EVERY)),
    waitingOverdueDays: opt(z.number().int().min(1).max(MAX_OVERDUE_DAYS)),
  })
  .strict();

/**
 * One part of the brain for the organisation (0064), as Settings, Brain and `set_brain` set it: on or
 * off, its cap per run, and its own options (checked as `set_brain` checks them, in `parseSetup`). A field left out,
 * or a null cap (the part's own default), leaves the install's own as it is, so a file never pins today's default.
 */
const brainPart = z
  .object({
    on: z.boolean().optional(),
    cap: z.number().int().min(1).max(MAX_RUN_CAP).nullable().optional(),
    options: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

/**
 * The brain: each part for the organisation, and each space's own switches, by the space's slug. Never the agent it
 * acts as (a person, or an identity Admin made), a secret or its run log.
 */
const brain = z
  .object({
    parts: z.record(z.enum(BRAIN_CAPABILITIES), brainPart).default({}),
    spaces: z.record(slug, z.record(z.enum(BRAIN_CAPABILITIES), z.boolean())).default({}),
  })
  .strict();

export const SETUP = z
  .object({
    format: z.literal(SETUP_FORMAT),
    version: z.literal(SETUP_VERSION),
    exportedAt: z.string().optional(),
    spaceTypes: z.array(spaceType).max(200).default([]),
    spaces: z.array(space).max(10_000).default([]),
    templates: z.array(template).max(500).default([]),
    roomPresets: z.array(roomPreset).max(PRESETS.length + MAX_OWN_ROOM_TYPES).default([]),
    brand: opt(brand),
    /** Ask for the organisation (§13.2), when an admin has set it; null leaves it as it is. */
    ask: opt(z.object({ on: z.boolean() }).strict()),
    /**
     * Hybrid search for the organisation (0052, Settings, Search), when an admin has set it, and off for an organisation
     * from before 0052 that nobody switched (its default), as the brain's parts are for one from before 0064; null, for
     * one that does what a new install does (on), leaves the install's own. Added to version 1 as the brain was: a
     * file written before it has none, and a Library before it refuses one that has it.
     */
    search: opt(z.object({ hybrid: z.boolean() }).strict()),
    notices: opt(notices),
    /** Each product's links (0039), by the name a link writes, as an admin set them. */
    suiteLinks: z.record(z.enum(SUITE_PREFIXES), z.boolean()).default({}),
    /** Who manages the spaces Fennec's events make, by sign-in address; null leaves it as it is. */
    fennec: opt(z.object({ defaultManager: opt(z.string().email().max(320)) }).strict()),
    /**
     * The brain (0064), added to version 1 as release 5 added a type's method: a file written before it has none and
     * leaves the brain as it is, and a Library before it refuses a file that has it (a part it does not know).
     */
    brain: opt(brain),
  })
  .strict();

export type Setup = z.infer<typeof SETUP>;
export type SetupSpaceType = Setup["spaceTypes"][number];
export type SetupSpace = Setup["spaces"][number];
export type SetupTemplate = Setup["templates"][number];
export type SetupBrain = NonNullable<Setup["brain"]>;

const where = (path: ReadonlyArray<string | number>) => (path.length ? path.join(".") : "the file");

/**
 * A file's text or object as a setup, or a `SetupRefusal` that says what is wrong with it: not JSON, not a Vulpes
 * setup, a version this Vulpes does not read, or the first field it cannot take.
 */
export function parseSetup(input: unknown): Setup {
  let value = input;
  if (typeof input === "string") {
    try {
      value = JSON.parse(input);
    } catch {
      throw new SetupRefusal("That file is not JSON. Download a setup from Settings, Setup file, and apply that.");
    }
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new SetupRefusal("That is not a Vulpes setup: it is not a JSON object.");
  const head = value as { format?: unknown; version?: unknown };
  if (head.format !== SETUP_FORMAT) {
    throw new SetupRefusal(`That is not a Vulpes setup: its format is ${JSON.stringify(head.format ?? null)}, and a setup's is "${SETUP_FORMAT}".`);
  }
  if (head.version !== SETUP_VERSION) {
    const newer = typeof head.version === "number" && head.version > SETUP_VERSION;
    throw new SetupRefusal(
      newer
        ? `That setup is version ${head.version}, written by a newer Vulpes; this one reads version ${SETUP_VERSION}. Update this install first, or export the file again from one on this version.`
        : `That setup's version is ${JSON.stringify(head.version ?? null)}; this Vulpes reads version ${SETUP_VERSION}.`,
    );
  }
  const parsed = SETUP.safeParse(value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    const unknown = issue.code === "unrecognized_keys" ? ` (${issue.keys.join(", ")} is not part of version ${SETUP_VERSION})` : "";
    throw new SetupRefusal(`That setup cannot be read: ${where(issue.path)}: ${issue.message}${unknown}. Nothing was changed.`);
  }
  const s = parsed.data;
  const twice = <T>(rows: T[], key: (r: T) => string, what: string) => {
    const seen = new Set<string>();
    for (const r of rows) {
      const k = key(r);
      if (seen.has(k)) throw new SetupRefusal(`That setup names the ${what} ${k} twice. Nothing was changed.`);
      seen.add(k);
    }
  };
  twice(s.spaceTypes, (t) => t.key, "space type");
  twice(s.spaces, (sp) => sp.slug, "space");
  twice(s.roomPresets, (p) => p.kind, "room type");
  if (s.roomPresets.filter((p) => p.usual).length > 1) throw new SetupRefusal("That setup marks more than one room type as the one new rooms start from. Nothing was changed.");
  twice(s.templates, (t) => templateKey(t), "template");
  // A part's options as `set_brain` takes them: its own keys, each in range, or the file is refused. Call notes' space
  // for calls with no company (H3) is named by its slug (`unmatchedSpace`), as every space here is, never by the id
  // `set_brain` takes; apply finds it on this install.
  for (const [capability, part] of Object.entries(s.brain?.parts ?? {}) as Array<[BrainCapability, NonNullable<SetupBrain["parts"][BrainCapability]>]>) {
    if (!part.options) continue;
    const options = { ...part.options };
    let space: string | null | undefined;
    if (capability === "listen") {
      if ("unmatchedSpaceId" in options) throw new SetupRefusal("That setup cannot be read: brain.parts.listen.options: a setup names the space for calls with no company by its slug (unmatchedSpace), never by an id. Nothing was changed.");
      if ("unmatchedSpace" in options) {
        const v = options.unmatchedSpace;
        if (v !== null && !slug.safeParse(v).success) throw new SetupRefusal("That setup cannot be read: brain.parts.listen.options.unmatchedSpace is a space's slug, or null for none. Nothing was changed.");
        space = v as string | null;
        delete options.unmatchedSpace;
      }
    }
    const checked = checkOptions(capability, options);
    if (typeof checked === "string") throw new SetupRefusal(`That setup cannot be read: brain.parts.${capability}.options: ${checked} Nothing was changed.`);
    part.options = space === undefined ? checked : { ...checked, unmatchedSpace: space };
  }
  return s;
}

/** A template's key in a setup: its space and its page's key, else its title. */
export const templateKey = (t: Pick<SetupTemplate, "space" | "page">): string => `${t.space}/${t.page.key ?? t.page.title}`;
