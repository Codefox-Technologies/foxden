/**
 * Applying a setup file (lib/setup/format.ts): Settings, Organisation's "Apply a setup", `apply_configuration` and
 * `scripts/setup.ts apply`, one service behind all three.
 *
 * - **Matched by key.** What this install lacks is added, what differs is changed, and a template the file marks
 *   archived (`active: false`) stops being a template, its pages kept. Nothing is ever deleted: a space type, a space,
 *   a template or a preset the file does not name is left as it is, and nothing here removes a row of any of them.
 * - **Through the screens' own functions.** Each change is the call its setting's screen makes (`defineSpaceType`,
 *   `setSpaceCollaboration`, `setMirror`, `setPreset`, ...), under its rights and its checks, audited as that change,
 *   and the whole apply once more as `setup.applied`. A change those functions refuse (a type whose link is in use, a
 *   space you do not manage) is `kept`, with their words, and the rest goes on.
 * - **What lets AI, or more people, do more is a person's** (lib/mcp/settings.ts' rule). Opening a space to more
 *   readers (private, admins, the whole organisation), switching on "AI edits save at once", "Ask
 *   may read this space", Ask itself, a space's hybrid search (its managers' switch: what of it reaches the embedding
 *   model) or outside sharing, widening what AI may do in a space type or raising its
 *   `linkMentions` to "on" (0079), moving a space into a type that lets AI do more, switching a part of the brain on
 *   (for the organisation or in a space), raising its cap or turning on or raising one of its options that lets AI do
 *   more, or more people read (`AI_WIDENING_OPTIONS`, call notes' `calls` set to "matched" among them), and §5.7's choice
 *   that a mirror's readers read its files: applied when a person applies the file, on screen or from the command
 *   line. Over MCP each is `skipped`, saying why, and the rest applies. The exceptions are the choices a new
 *   organisation now starts with (product owner, lib/brain/automatic.ts), which whoever applies a setup
 *   over MCP makes as on screen, being a manager acting as themselves (an agent identity applies no setup): what AI
 *   may do in a space type and its `linkMentions`, moving a space into such a type, a part of the brain switched on,
 *   and the options that widen who reads (`AI_WIDENING_OPTIONS`' entries that say why: call notes' `calls` and
 *   `makeSpaces`, overview pages' `showStage`, each moment). Raising a cap, and turning on or raising an option that
 *   only lets AI do more, stay skipped over MCP. A template's pages over MCP are AI writes,
 *   held to the space's rules like `save_page`. The stated exception is hybrid search for the organisation (founder):
 *   an admin's agent acts as the admin, as `set_hybrid_search` does, and it changes what is sent for
 *   search, not what the brain may write or who may read; switching it on applies however the file is applied, and
 *   the change says what it sends (`HYBRID_SENDS`).
 * - **One transaction, previewed first.** A dry run applies everything and rolls it back, so the preview is exactly
 *   what applying would do.
 */
import { deletedSpaces } from "@/lib/spaces/lifecycle";
import { saysWords, spaceOfOldSlug, TAIL_LENGTH, tailedSlug } from "@/lib/spaces/slug";
import { createHash } from "node:crypto";
import { VISIBILITY_ORDER, type Visibility } from "@codefox/shared/access";
import { actionError } from "@codefox/shared/http/action.ts";
import { appForPrefix, SUITE_PREFIXES } from "@codefox/shared/contracts/suite-graph.ts";
import { and, eq, inArray, isNotNull, isNull, ne, sql } from "drizzle-orm";
import type { DbOrTx, Tx } from "@/lib/db/client";
import { audit, brainSettings, brands, fennecSettings, mirrors, noticeDefaultChoices, noticeDefaults, pages, roomSources, spaceMembers, spaces, spaceTypes, users, versions } from "@/lib/db/schema";
import { gardenOptions } from "@/lib/brain/garden/options";
import { MOMENT_IDS, MOMENT_WIDENS, momentOptions } from "@/lib/brain/moments/registry";
import { namedIdentity } from "@/lib/brain/identity";
import { makeSpacesProblem } from "@/lib/brain/listen/company-space";
import { brainFiling, brainFilingWords, brainViewer } from "@/lib/brain/listen/may-file";
import { BRAIN_CAPABILITIES, brainWords, CAPABILITIES, followupOptions, listenOptions, orgSwitches, pageOptions, setOrgBrain, setSpaceBrain, spaceChoices, type BrainCapability, type OrgChange } from "@/lib/brain/settings";
import { newId } from "@/lib/ids";
import { setDefaultManager } from "@/lib/integrations/fennec/settings";
import { setMirror, otherReaders } from "@/lib/mirror/config";
import { setOrganisationDefaults, type DefaultsChange } from "@/lib/notifications/defaults";
import { TOPICS, type Topic } from "@/lib/notifications/topics";
import { keyHolder } from "@/lib/pages/keys";
import { insertPage, renamePage } from "@/lib/pages/write";
import { setBrand, setBrandLogo } from "@/lib/render/brand";
import { addRoomType, setRoomTypeOffered, setUsualRoomType } from "@/lib/rooms/room-types";
import { presetsOf, setPreset, setPresetTerms } from "@/lib/rooms/rooms";
import { getSpace, readableSpace, type Viewer } from "@/lib/spaces/access";
import { linkedRecordChanged } from "@/lib/spaces/logo";
import { isReservedSlug } from "@/lib/spaces/slug";
import { defineSpaceType, listSpaceTypes, setSpaceType, type SpaceType, type SpaceTypeInput } from "@/lib/spaces/types";
import { setAiWritesDirectly, setAllowOutsideSharing, setGraphColour, setSpaceCollaboration, setSpaceLook, setSpaceVisibility } from "@/lib/spaces/write";
import { setRoomsMayShow } from "@/lib/rooms/rooms";
import { askOn, setAskOn, setAskReads, setSuiteLinks, suiteSwitches } from "@/lib/suite/settings";
import { setOfferOrganisationTemplates } from "@/lib/templates/settings";
import { setTemplateScope } from "@/lib/templates/mark";
import { setSpaceQuota } from "@/lib/files/quota";
import { HYBRID_SENDS, hybridOn, setHybridOn, setSpaceHybrid } from "@/lib/search/hybrid-settings";
import { latestVersion } from "@/lib/write/versions";
import { writePage } from "@/lib/write/write";
import { parseSetup, SetupRefusal, templateKey, type Setup, type SetupSpace, type SetupSpaceType, type SetupTemplate, type TemplatePage } from "./format";

/** Who applies it: a person on screen, an operator's script as a named admin, or an MCP call. */
export type SetupBy = "screen" | "cli" | "mcp";

export const SETUP_PARTS = ["spaceTypes", "spaces", "templates", "roomPresets", "brand", "ask", "search", "notices", "suiteLinks", "fennec", "brain"] as const;
export type SetupPart = (typeof SETUP_PARTS)[number];

/**
 * One difference between the file and this install. `kept`: the file asks for it and this install keeps what it has
 * (with why). `skipped`: it lets AI do more, and an MCP call does not apply that (with what would).
 */
export interface SetupChange {
  part: SetupPart;
  key: string;
  kind: "added" | "changed" | "archived" | "restored" | "kept" | "skipped";
  detail?: string;
}

export interface SetupResult {
  dryRun: boolean;
  changes: SetupChange[];
  /** What the file names that this install has not, and what it left out for it. */
  warnings: string[];
  /** Per part, how many of each kind. */
  summary: Partial<Record<SetupPart, Partial<Record<SetupChange["kind"], number>>>>;
}

/** The words for a switch an MCP call leaves for a person. */
export const NEEDS_A_PERSON = (what: string) =>
  `${what} lets AI do more here, so a person applies it: on Settings, Organisation (Apply a setup) or with scripts/setup.ts, never over MCP.`;
/** The same, for a change that widens something other than what AI may do (who reads a call's notes, H3), saying what. */
export const NEEDS_A_PERSON_FOR = (what: string, why: string) =>
  `${what} ${why}, so a person applies it: on Settings, Organisation (Apply a setup) or with scripts/setup.ts, never over MCP.`;

class DryRun extends Error {}

/** A template page the write path refused for what AI may do in its space (`forbidden` or `proposals-only`). */
class AiReachRefusal extends Error {}

interface Ctx {
  tx: Tx;
  viewer: Viewer;
  by: SetupBy;
  sessionId: string | null;
  changes: SetupChange[];
  warnings: string[];
}

const person = (c: Ctx) => c.by !== "mcp";
const note = (c: Ctx, part: SetupPart, key: string, kind: SetupChange["kind"], detail?: string) => c.changes.push({ part, key, kind, ...(detail ? { detail } : {}) });

/** One change, in a savepoint of its own: refused, it leaves nothing behind and answers its words. */
async function attempt(c: Ctx, fn: (sp: Tx) => Promise<unknown>): Promise<string | null> {
  try {
    await c.tx.transaction(async (sp) => {
      await fn(sp);
    });
    return null;
  } catch (err) {
    return actionError(err, "This install refused it.").error;
  }
}

/** The fields of `want` that differ from `have`, compared as JSON. */
function differing<T extends Record<string, unknown>, K extends keyof T>(want: T, have: Partial<Record<K, unknown>>, fields: ReadonlyArray<K>): K[] {
  return fields.filter((f) => JSON.stringify(want[f] ?? null) !== JSON.stringify(have[f] ?? null));
}

/**
 * Applies `input` to the viewer's organisation as `by`, or with `dryRun` says what it would do and changes nothing.
 * The viewer must be an active admin, a person (an agent is never an admin). A file that is not a setup this Library
 * reads is refused before anything is read (`SetupRefusal`).
 */
export async function applySetup(db: DbOrTx, viewer: Viewer, input: unknown, opts: { dryRun: boolean; by: SetupBy; sessionId?: string | null }): Promise<SetupResult> {
  const setup = parseSetup(input);
  const [me] = await db
    .select({ role: users.role, kind: users.kind })
    .from(users)
    .where(and(eq(users.id, viewer.id), eq(users.organisationId, viewer.organisationId), isNull(users.deactivatedAt)));
  if (me?.role !== "admin" || me.kind !== "person") throw new SetupRefusal("Only a manager applies a setup.");
  const admin: Viewer = { id: viewer.id, organisationId: viewer.organisationId, role: "admin", kind: "person" };
  const changes: SetupChange[] = [];
  const warnings: string[] = [];
  try {
    await db.transaction(async (tx) => {
      // One apply at a time per organisation: a second waits, then reads what the first did.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`library:setup:${admin.organisationId}`}))`);
      const c: Ctx = { tx, viewer: admin, by: opts.by, sessionId: opts.sessionId ?? null, changes, warnings };
      await applySpaceTypes(c, setup.spaceTypes);
      const slugs = await applySpaces(c, setup.spaces);
      await applyTemplates(c, setup.templates, slugs);
      await applyStartingTemplates(c, setup.spaceTypes, slugs);
      await applyRoomPresets(c, setup.roomPresets, slugs);
      await applyOrganisation(c, setup);
      await applyBrain(c, setup.brain, slugs);
      if (changes.some((ch) => ch.kind !== "kept" && ch.kind !== "skipped")) {
        await tx.insert(audit).values({
          id: newId("aud"),
          organisationId: admin.organisationId,
          actorId: admin.id,
          action: "setup.applied",
          subjectKind: "organisation",
          subjectId: admin.organisationId,
          detail: { by: opts.by, summary: summaryOf(changes) },
        });
      }
      if (opts.dryRun) throw new DryRun();
    });
  } catch (err) {
    if (!(err instanceof DryRun)) throw err;
  }
  return { dryRun: opts.dryRun, changes, warnings, summary: summaryOf(changes) };
}

function summaryOf(changes: SetupChange[]): SetupResult["summary"] {
  const summary: SetupResult["summary"] = {};
  for (const ch of changes) {
    const counts = (summary[ch.part] ??= {});
    counts[ch.kind] = (counts[ch.kind] ?? 0) + 1;
  }
  return summary;
}

// `staleAfterDays` (0062) and `linkMentions` (0079) only where the file sets them; `startingTemplate` is set after applyTemplates (applyStartingTemplates).
const TYPE_FIELDS = ["singular", "plural", "position", "railCap", "goLetters", "look", "icon", "emoji", "link", "holdsRooms", "outsideSharing", "forOneParty", "defaultVisibility", "graphSlot", "columns", "agents", "staleAfterDays", "linkMentions"] as const;

const typeAsFile = (t: SpaceType): Omit<SetupSpaceType, "key" | "legacyKind" | "startingTemplate" | "instructions"> => ({
  singular: t.singular,
  plural: t.plural,
  position: t.position,
  railCap: t.railCap,
  goLetters: t.goLetters,
  look: t.look,
  icon: t.icon,
  emoji: t.emoji,
  link: t.link ? `${t.link.app}:${t.link.recordType}` : null,
  holdsRooms: t.holdsRooms,
  outsideSharing: t.outsideSharing,
  forOneParty: t.forOneParty,
  defaultVisibility: t.defaultVisibility,
  graphSlot: t.graphSlot,
  columns: t.columns,
  agents: t.agents,
  staleAfterDays: t.staleAfterDays,
  linkMentions: t.linkMentions,
});

/** The fields of a type the file sets: an unset staleness or linkMentions (null, or left out) leaves the install's own. */
const typeFieldsOf = (want: SetupSpaceType, fields: ReadonlyArray<(typeof TYPE_FIELDS)[number]>) =>
  fields.filter((f) => (f !== "staleAfterDays" || want.staleAfterDays != null) && (f !== "linkMentions" || want.linkMentions != null));

function typeInput(want: SetupSpaceType, fields: ReadonlyArray<(typeof TYPE_FIELDS)[number]>): SpaceTypeInput {
  const input: SpaceTypeInput = { key: want.key };
  for (const f of typeFieldsOf(want, fields)) {
    if (f === "link") {
      const [app, recordType] = want.link ? want.link.split(":") : [];
      input.link = want.link ? { app: app!, recordType: recordType! } : null;
    } else Object.assign(input, { [f]: want[f] });
  }
  // The look and its icon or emoji go together (0043's CHECK holds the pair).
  if (fields.some((f) => f === "look" || f === "icon" || f === "emoji")) Object.assign(input, { look: want.look, icon: want.icon, emoji: want.emoji });
  return input;
}

async function applySpaceTypes(c: Ctx, wanted: Setup["spaceTypes"]): Promise<void> {
  const have = new Map((await listSpaceTypes(c.tx, c.viewer.organisationId)).map((t) => [t.key, t]));
  for (const want of wanted) {
    const current = have.get(want.key);
    if (!current) {
      // A new type takes any reach, as define_space_type's does: no space is in it yet.
      const refused = await attempt(c, (sp) => defineSpaceType(sp, c.viewer, typeInput(want, TYPE_FIELDS)));
      note(c, "spaceTypes", want.key, refused ? "kept" : "added", refused ?? undefined);
      if (!refused && want.legacyKind) await setLegacyKind(c, want);
      continue;
    }
    const fields = typeFieldsOf(want, differing({ ...want }, typeAsFile(current), TYPE_FIELDS));
    // What AI may do in a type, and whether its saves link what they name, apply over MCP too: whoever applies a setup
    // is a manager acting as themselves (`applySetup` refuses anyone else), and that choice is theirs
    // there as on screen.
    if (fields.length) {
      const refused = await attempt(c, (sp) => defineSpaceType(sp, c.viewer, typeInput(want, fields)));
      note(c, "spaceTypes", want.key, refused ? "kept" : "changed", refused ?? fields.join(", "));
    }
    if ((want.legacyKind ?? null) !== (current.legacyKind ?? null)) await setLegacyKind(c, want);
  }
}

/** The older word a type answers to (0043's bridge): set where no other type here answers to it, else kept and said. */
async function setLegacyKind(c: Ctx, want: SetupSpaceType): Promise<void> {
  const org = c.viewer.organisationId;
  if (want.legacyKind) {
    const [other] = await c.tx.select({ key: spaceTypes.key }).from(spaceTypes).where(and(eq(spaceTypes.organisationId, org), eq(spaceTypes.legacyKind, want.legacyKind), ne(spaceTypes.key, want.key)));
    if (other) {
      note(c, "spaceTypes", want.key, "kept", `${other.key} answers to the older word "${want.legacyKind}" here, and one type does.`);
      return;
    }
  }
  await c.tx.update(spaceTypes).set({ legacyKind: want.legacyKind, updatedAt: new Date() }).where(and(eq(spaceTypes.organisationId, org), eq(spaceTypes.key, want.key)));
  note(c, "spaceTypes", want.key, "changed", "legacyKind");
}

interface SpaceNow {
  id: string;
  slug: string;
  name: string;
  kind: string;
  type: SpaceType | null;
  visibility: string;
  linkedRecord: string | null;
  icon: string | null;
  emoji: string | null;
  hue: string | null;
  graphColour: number | null;
  uploadQuotaMb: number | null;
  allowOutsideSharing: boolean;
  commentsFrom: string;
  suggestionsFrom: string;
  reviewAsks: string;
  offerOrganisationTemplates: boolean;
  askReads: boolean;
  aiWritesDirectly: boolean;
  roomsMayShow: boolean;
  suiteApp: string | null;
  mirror: { repository: string; branch: string; paths: string[] } | null;
  /** 0052: its managers' switch, null while unset (on). */
  hybridSearch: boolean | null;
}

/** The shared and mirrored spaces the applying admin can open, as the file speaks of them. */
async function spacesNow(c: Ctx): Promise<SpaceNow[]> {
  const types = new Map((await listSpaceTypes(c.tx, c.viewer.organisationId)).map((t) => [t.id, t]));
  const rows = await c.tx
    .select({ space: spaces, mirror: { repository: mirrors.repository, branch: mirrors.branch, paths: mirrors.paths }, rooms: roomSources.spaceId })
    .from(spaces)
    .leftJoin(mirrors, eq(mirrors.spaceId, spaces.id))
    .leftJoin(roomSources, and(eq(roomSources.organisationId, spaces.organisationId), eq(roomSources.spaceId, spaces.id)))
    .where(and(eq(spaces.organisationId, c.viewer.organisationId), inArray(spaces.kind, ["shared", "mirrored"]), readableSpace(c.viewer)));
  return rows.map(({ space: s, mirror, rooms }) => ({
    id: s.id,
    slug: s.slug,
    name: s.name,
    kind: s.kind,
    type: s.typeId ? (types.get(s.typeId) ?? null) : null,
    visibility: s.visibility,
    linkedRecord: s.linkedRecordId,
    icon: s.icon,
    emoji: s.emoji,
    hue: s.hue,
    graphColour: s.graphColour,
    uploadQuotaMb: s.uploadQuotaMb,
    allowOutsideSharing: s.allowOutsideSharing,
    commentsFrom: s.commentsFrom,
    suggestionsFrom: s.suggestionsFrom,
    reviewAsks: s.reviewAsks,
    offerOrganisationTemplates: s.offerOrganisationTemplates,
    askReads: s.askReads,
    aiWritesDirectly: s.aiWritesDirectly,
    roomsMayShow: rooms !== null,
    suiteApp: s.suiteApp,
    mirror: mirror?.repository ? { repository: mirror.repository, branch: mirror.branch!, paths: mirror.paths! } : null,
    hybridSearch: s.hybridSearch,
  }));
}

/** Applies each space in the file; answers every slug the file names that is here now, with its space's id. */
async function applySpaces(c: Ctx, wanted: SetupSpace[]): Promise<Map<string, string>> {
  const now = await spacesNow(c);
  const bySlug = new Map(now.map((s) => [s.slug, s]));
  const byRecord = new Map(now.filter((s) => s.linkedRecord && s.type).map((s) => [`${s.type!.key}/${s.linkedRecord}`, s]));
  const types = new Map((await listSpaceTypes(c.tx, c.viewer.organisationId)).map((t) => [t.key, t]));
  const ids = new Map<string, string>();
  let waitingForPeer = 0;
  // A space an earlier apply made under another address (`makeSpace`: the file's slug with a tail), found again so a
  // second apply makes no second space: one the applier can open, of the file's type and kind, with the file's name,
  // whose address is the file's slug and a tail, and that the file does not name itself.
  const named = new Set(wanted.map((w) => w.slug));
  const tailed = (want: SetupSpace): SpaceNow | undefined =>
    now
      .filter((s) => !named.has(s.slug) && s.slug !== want.slug && saysWords(s.slug, tailBase(want.slug)) && s.kind === want.kind && s.type?.key === want.type && s.name.trim().toLowerCase() === want.name.trim().toLowerCase())
      .sort((a, b) => (a.slug < b.slug ? -1 : 1))[0];
  for (const want of wanted) {
    const type = types.get(want.type);
    const byItsRecord = want.linkedRecord ? byRecord.get(`${want.type}/${want.linkedRecord}`) : undefined;
    const have = byItsRecord ?? bySlug.get(want.slug) ?? tailed(want);
    if (have) {
      if (have.kind !== want.kind) {
        note(c, "spaces", want.slug, "kept", `It is a ${have.kind} space here: a setup does not change what a space runs on.`);
        continue;
      }
      if (have.slug !== want.slug) c.warnings.push(`${want.name} (${want.slug} in the file) is here as ${have.slug}, found by its ${have === byItsRecord ? "record" : "name"}.`);
      ids.set(want.slug, have.id);
      if (have.name !== want.name) note(c, "spaces", want.slug, "kept", `Named ${have.name} here: a setup does not rename a space.`);
      if ((have.linkedRecord ?? null) !== (want.linkedRecord ?? null)) {
        note(c, "spaces", want.slug, "kept", have.linkedRecord ? "Linked to another record here: a setup does not relink a space." : "Not linked to a record here: a setup does not link a space.");
      }
      const done = await applySpaceSettings(c, want, have, types);
      if (done.length) note(c, "spaces", want.slug, "changed", done.join(", "));
      continue;
    }
    if (!type) {
      note(c, "spaces", want.slug, "kept", `There is no space type ${want.type} here, so the space was not made.`);
      continue;
    }
    if (isReservedSlug(want.slug)) {
      note(c, "spaces", want.slug, "kept", "That slug names another product's links, so no space takes it.");
      continue;
    }
    let made = { id: "", slug: want.slug };
    const refused = await attempt(c, async (sp) => {
      made = await makeSpace(c, sp, want, type);
    });
    if (refused) {
      note(c, "spaces", want.slug, "kept", refused);
      continue;
    }
    const { id } = made;
    ids.set(want.slug, id);
    note(c, "spaces", want.slug, "added", made.slug === want.slug ? undefined : OTHER_ADDRESS);
    if (want.linkedRecord && type.link) waitingForPeer++;
    // What a new space has, then what the file asks of it: each switch through its own screen's call.
    const fresh: SpaceNow = {
      id,
      slug: made.slug,
      name: want.name,
      kind: want.kind,
      type,
      visibility: want.visibility,
      linkedRecord: type.link ? want.linkedRecord : null,
      icon: null,
      emoji: null,
      hue: null,
      graphColour: null,
      uploadQuotaMb: null,
      allowOutsideSharing: false,
      commentsFrom: "readers",
      suggestionsFrom: "readers",
      reviewAsks: "watchers",
      offerOrganisationTemplates: true,
      askReads: true,
      aiWritesDirectly: false,
      roomsMayShow: false,
      suiteApp: null,
      mirror: null,
      hybridSearch: null,
    };
    await applySpaceSettings(c, want, fresh, types);
  }
  if (waitingForPeer) c.warnings.push(`${waitingForPeer} new space${waitingForPeer === 1 ? " is" : "s are"} linked to a Fennec record: each shows it once Fennec is paired here.`);
  return ids;
}

/** The file's slug, cut so that it and a tail still fit an address (63 characters, 0094's check). */
const tailBase = (slug: string) => slug.slice(0, 62 - TAIL_LENGTH).replace(/-+$/, "");

/**
 * What a new space is noted with when it could not take the file's slug. The same words whatever stood in the way, and
 * with no address in them, so a preview and the apply after it read alike.
 */
export const OTHER_ADDRESS =
  "Made at another address: the file's slug with a few random letters after it, as a space made on screen has. It is found again by its name when this file is applied again.";

/**
 * A new space, made as a person makes one (lib/spaces/write.ts' `createSpace`), its applier managing it. It takes the
 * file's slug where that is free. Where it is not (a space the applier cannot open has it, or a deleted one they may
 * not restore, or it is an address a space had before), the space is made all the same at the slug with a random tail
 * (`tailedSlug`), noted in one set of words (`OTHER_ADDRESS`): the apply never refuses because of a space the applier
 * cannot read, and never says which of those it was. The one holder that is named is a deleted space the applier may
 * restore themselves (`deletedSpaces`, which lists it to them anyway), so they bring it back rather than make a second.
 */
async function makeSpace(c: Ctx, sp: Tx, want: SetupSpace, type: SpaceType): Promise<{ id: string; slug: string }> {
  const org = c.viewer.organisationId;
  const [taken] = await sp.select({ id: spaces.id, deletedAt: spaces.deletedAt }).from(spaces).where(and(eq(spaces.organisationId, org), eq(spaces.slug, want.slug)));
  if (taken?.deletedAt && (await deletedSpaces(sp, c.viewer)).some((d) => d.id === taken.id)) {
    throw new Error("A deleted space has that slug. Restore it from Deleted spaces and apply the file again, or give the space another slug in the file.");
  }
  const slug = taken || (await spaceOfOldSlug(sp, org, want.slug)) ? await tailedSlug(sp, org, tailBase(want.slug)) : want.slug;
  if (want.linkedRecord && !type.link) c.warnings.push(`${want.slug}: ${type.plural} link to no record here, so it was made unlinked.`);
  const linkedRecordId = type.link ? want.linkedRecord : null;
  if (linkedRecordId) {
    const [other] = await sp.select({ id: spaces.id }).from(spaces).where(and(eq(spaces.typeId, type.id), eq(spaces.linkedRecordId, linkedRecordId)));
    if (other) throw new Error(`That record has a space in ${type.plural} already.`);
  }
  const id = newId("spc");
  await sp.insert(spaces).values({
    id,
    organisationId: org,
    kind: want.kind,
    typeId: type.id,
    slug,
    name: want.name,
    visibility: want.visibility,
    linkedRecordId,
    createdBy: c.viewer.id,
    createdChannel: c.by === "mcp" ? "mcp" : c.by === "cli" ? "import" : "editor",
  });
  await sp.insert(spaceMembers).values({ organisationId: org, spaceId: id, userId: c.viewer.id, spaceRight: "manage" });
  if (linkedRecordId) await linkedRecordChanged(sp, org, id);
  return { id, slug };
}

/** Whether `to` lets more people read a space than `from`: the sharing ladder, widest first (`VISIBILITY_ORDER`). */
const widensVisibility = (from: string, to: string) => VISIBILITY_ORDER.indexOf(to as Visibility) < VISIBILITY_ORDER.indexOf(from as Visibility);
const VISIBILITY_WORDS: Record<string, string> = { org: "everyone in the organisation", admins: "the organisation's managers", private: "its members" };
const VISIBILITY_NOW: Record<string, string> = { org: "everyone", admins: "only managers", private: "only its members" };

/** A space's settings, each through its own screen's call. Answers the fields it changed; kept and skipped ones are noted. */
async function applySpaceSettings(c: Ctx, want: SetupSpace, have: SpaceNow, types: Map<string, SpaceType>): Promise<string[]> {
  const done: string[] = [];
  const keep = (field: string, why: string) => note(c, "spaces", want.slug, "kept", `${field}: ${why}`);
  const step = async (field: string, fn: (sp: Tx) => Promise<unknown>) => {
    const refused = await attempt(c, fn);
    if (refused) keep(field, refused);
    else done.push(field);
  };
  const skip = (what: string) => note(c, "spaces", want.slug, "skipped", NEEDS_A_PERSON(what));
  const skipFor = (what: string, why: string) => note(c, "spaces", want.slug, "skipped", NEEDS_A_PERSON_FOR(what, why));
  const id = have.id;
  const mirrored = have.kind === "mirrored";

  if (have.type?.key !== want.type) {
    const next = types.get(want.type);
    if (!next) keep("type", `there is no space type ${want.type} here.`);
    else await step("type", (sp) => setSpaceType(sp, c.viewer, id, want.type));
  }
  if (want.visibility !== have.visibility) {
    // Opening a space to more people (private, then admins, then the whole organisation) is a person's; narrowing it
    // always applies. §5.7: widening a mirrored space's readers is the applying person's explicit choice too.
    if (!person(c) && widensVisibility(have.visibility, want.visibility)) skipFor(`Opening it to ${VISIBILITY_WORDS[want.visibility]} (${VISIBILITY_NOW[have.visibility]} read it now)`, "widens who reads it");
    else await step("visibility", (sp) => setSpaceVisibility(sp, c.viewer, id, want.visibility, { mirrorReadersChosen: person(c) }));
  }
  const look = differing(want, have, ["icon", "emoji", "hue"]);
  if (look.length) await step("look", (sp) => setSpaceLook(sp, c.viewer, id, { icon: want.icon, emoji: want.emoji, hue: want.hue }));
  if (want.graphColour !== have.graphColour) await step("graphColour", (sp) => setGraphColour(sp, c.viewer, id, want.graphColour));
  if (want.uploadQuotaMb !== have.uploadQuotaMb) await step("uploadQuotaMb", (sp) => setSpaceQuota(sp, c.viewer, id, want.uploadQuotaMb));
  const collaboration = differing(want, have, ["commentsFrom", "suggestionsFrom", "reviewAsks"]);
  if (collaboration.length) {
    await step(collaboration.join(", "), (sp) =>
      setSpaceCollaboration(sp, c.viewer, id, { commentsFrom: want.commentsFrom, suggestionsFrom: want.suggestionsFrom, reviewAsks: want.reviewAsks }),
    );
  }
  if (want.offerOrganisationTemplates !== have.offerOrganisationTemplates) await step("offerOrganisationTemplates", (sp) => setOfferOrganisationTemplates(sp, c.viewer, id, want.offerOrganisationTemplates));
  if (want.roomsMayShow !== have.roomsMayShow) await step("roomsMayShow", (sp) => setRoomsMayShow(sp, c.viewer, id, want.roomsMayShow));
  // The switches that let AI, or anyone outside, do more: a person's.
  if (want.askReads !== have.askReads) {
    if (want.askReads && !person(c)) skip("Letting Ask read it");
    else await step("askReads", (sp) => setAskReads(sp, c.viewer, id, want.askReads));
  }
  if (!mirrored && want.aiWritesDirectly !== have.aiWritesDirectly) {
    if (want.aiWritesDirectly && !person(c)) skip('"AI edits save at once"');
    else await step("aiWritesDirectly", (sp) => setAiWritesDirectly(sp, c.viewer, id, want.aiWritesDirectly));
  }
  if (!mirrored && want.allowOutsideSharing !== have.allowOutsideSharing) {
    if (want.allowOutsideSharing && !person(c)) skip("Allowing outside sharing");
    else await step("allowOutsideSharing", (sp) => setAllowOutsideSharing(sp, c.viewer, id, want.allowOutsideSharing));
  }
  // 0052: null (or left out) leaves its managers' own; unset here reads as on.
  if (want.hybridSearch != null && want.hybridSearch !== (have.hybridSearch ?? true)) {
    if (want.hybridSearch && !person(c)) skip("Sending its pages to the embedding model for hybrid search");
    else await step("hybridSearch", (sp) => setSpaceHybrid(sp, c.viewer, id, want.hybridSearch!));
  }
  if ((want.suiteApp ?? null) !== have.suiteApp) await step("suiteApp", (sp) => setSuiteHome(c, sp, id, want.suiteApp ?? null));
  if (want.mirror && !mirrored) keep("mirror", "it is not a mirrored space here, so it follows no repository.");
  if (want.mirror && mirrored) {
    const same = have.mirror && have.mirror.repository === want.mirror.repository && have.mirror.branch === want.mirror.branch && [...have.mirror.paths].sort().join("\n") === [...want.mirror.paths].sort().join("\n");
    if (!same) {
      const others = await otherReaders(c.tx, c.viewer, id);
      if (others > 0 && !person(c)) skip(`Its mirror (${others} other ${others === 1 ? "person reads" : "people read"} the space, and §5.7's choice that they read these files)`);
      else {
        await step("mirror", (sp) => setMirror(sp, c.viewer, id, { repository: want.mirror!.repository, branch: want.mirror!.branch, paths: want.mirror!.paths, readersChosen: person(c) }));
        if (!have.mirror) c.warnings.push(`${want.slug} mirrors ${want.mirror.repository}: a setup carries no deploy key or token, so give it one on the space's settings if the repository is private.`);
      }
    }
  }
  return done;
}

/**
 * Which product's filed documents a space holds (0042): what its first filing would have made, given to the space the
 * file names, so the next filing finds it. One space per product: another holding it here keeps it.
 */
async function setSuiteHome(c: Ctx, sp: Tx, spaceId: string, app: string | null): Promise<void> {
  if (app) {
    const [other] = await sp.select({ slug: spaces.slug }).from(spaces).where(and(eq(spaces.organisationId, c.viewer.organisationId), eq(spaces.suiteApp, app), ne(spaces.id, spaceId)));
    if (other) throw new Error(`${other.slug} holds ${app}'s filed documents here, and one space does.`);
  }
  await sp.update(spaces).set({ suiteApp: app }).where(eq(spaces.id, spaceId));
  await sp.insert(audit).values({ id: newId("aud"), organisationId: c.viewer.organisationId, actorId: c.viewer.id, action: "space.suite_app", subjectKind: "space", subjectId: spaceId, detail: { to: app } });
}

interface PageNow {
  id: string;
  title: string;
  key: string | null;
  scope: string | null;
}

/** A template's root here: by its key in the space, else a live template there with its title. */
async function findTemplate(c: Ctx, spaceId: string, page: TemplatePage): Promise<PageNow | null> {
  if (page.key) {
    const held = await keyHolder(c.tx, spaceId, page.key);
    if (!held) return null;
    const [row] = await c.tx.select({ id: pages.id, title: pages.title, key: pages.key, scope: pages.templateScope }).from(pages).where(eq(pages.id, held.id));
    return row ?? null;
  }
  const [row] = await c.tx
    .select({ id: pages.id, title: pages.title, key: pages.key, scope: pages.templateScope })
    .from(pages)
    .where(and(eq(pages.spaceId, spaceId), eq(pages.title, page.title), isNotNull(pages.templateScope), isNull(pages.trashedAt)))
    .limit(1);
  return row ?? null;
}

async function applyTemplates(c: Ctx, wanted: SetupTemplate[], slugs: Map<string, string>): Promise<void> {
  for (const want of wanted) {
    const key = templateKey(want);
    const spaceId = slugs.get(want.space) ?? (await spaceIdBySlug(c, want.space));
    if (!spaceId) {
      note(c, "templates", key, "kept", `There is no space ${want.space} here that you can open.`);
      continue;
    }
    const found = await findTemplate(c, spaceId, want.page);
    if (!found) {
      if (!want.active) continue;
      const refused = await templateStep(c, async (sp) => {
        const rootId = await writeTemplatePage(c, sp, spaceId, null, want.page);
        await setTemplateScope(sp, c.viewer, rootId, want.scope);
      });
      note(c, "templates", key, refused?.kind ?? "added", refused?.words);
      continue;
    }
    if (!want.active) {
      if (found.scope === null) continue;
      const refused = await attempt(c, (sp) => setTemplateScope(sp, c.viewer, found.id, null));
      note(c, "templates", key, refused ? "kept" : "archived", refused ?? "It is no longer offered as a template; its pages stay.");
      continue;
    }
    const changed: string[] = [];
    const refused = await templateStep(c, async (sp) => {
      changed.push(...(await updateTemplatePage(c, sp, spaceId, found.id, want.page)));
      if (found.scope !== want.scope) {
        await setTemplateScope(sp, c.viewer, found.id, want.scope);
        changed.push(found.scope === null ? "restored" : "scope");
      }
    });
    if (refused) note(c, "templates", key, refused.kind, refused.words);
    else if (changed.includes("restored")) note(c, "templates", key, "restored", changed.filter((x) => x !== "restored").join(", ") || undefined);
    else if (changed.length) note(c, "templates", key, "changed", changed.join(", "));
  }
}

/**
 * Each type's starting template (0062) and its instructions for agents (0077), once the file's templates are here:
 * the organisation template its space and key (else title) name, or none. One the install does not have is kept as it
 * is, with a warning.
 */
async function applyStartingTemplates(c: Ctx, wanted: Setup["spaceTypes"], slugs: Map<string, string>): Promise<void> {
  const have = new Map((await listSpaceTypes(c.tx, c.viewer.organisationId)).map((t) => [t.key, t]));
  const fields = [
    { file: "startingTemplate", column: "startingTemplateId", words: (plural: string, title: string, space: string) => `${plural} start from ${title} in ${space}, which is not an organisation template here: the type keeps the starting template it has.` },
    { file: "instructions", column: "instructionsTemplateId", words: (plural: string, title: string, space: string) => `${plural} follow ${title} in ${space} as their instructions for agents, which is not an organisation template here: the type keeps the instructions it has.` },
  ] as const;
  for (const want of wanted) {
    const current = have.get(want.key);
    if (!current) continue;
    for (const f of fields) {
      const ref = want[f.file];
      if (ref === undefined) continue;
      let id: string | null = null;
      if (ref) {
        const spaceId = slugs.get(ref.space) ?? (await spaceIdBySlug(c, ref.space));
        const found = spaceId ? await findTemplate(c, spaceId, { title: ref.title, key: ref.key, folder: false, markdown: "", pages: [] }) : null;
        if (!found || found.scope !== "organisation") {
          c.warnings.push(f.words(current.plural, ref.title, ref.space));
          continue;
        }
        id = found.id;
      }
      if (id === current[f.column]) continue;
      const refused = await attempt(c, (sp) => defineSpaceType(sp, c.viewer, { key: want.key, [f.column]: id }));
      note(c, "spaceTypes", want.key, refused ? "kept" : "changed", refused ?? f.file);
    }
  }
}

/**
 * Call notes' options as this install takes them (H3): the space for calls with no company, named in the file by its
 * slug, becomes this install's space id; a slug this install has no shared space for, or one the brain's agent cannot
 * file a page in (Settings, Brain's own check, lib/brain/listen/may-file.ts), is `kept` with why, and only that option
 * is left as it is, never the rest of the part's change.
 */
async function unmatchedSpaceHere(c: Ctx, options: Record<string, unknown>, slugs: Map<string, string>): Promise<Record<string, unknown>> {
  if (!("unmatchedSpace" in options)) return options;
  const { unmatchedSpace, ...rest } = options;
  if (unmatchedSpace === null) return { ...rest, unmatchedSpaceId: null };
  const slug = String(unmatchedSpace);
  const id = slugs.get(slug) ?? (await spaceIdBySlug(c, slug));
  const space = id ? await getSpace(c.tx, c.viewer, { id }) : null;
  if (space?.kind === "shared") {
    const agent = await namedIdentity(c.tx, c.viewer.organisationId);
    const how = agent ? await brainFiling(c.tx, brainViewer(c.viewer.organisationId, agent.userId), space.id) : "version";
    if (how === "version" || how === "proposal") return { ...rest, unmatchedSpaceId: space.id };
    const words = brainFilingWords(how, space.name);
    note(c, "brain", "listen/unmatchedSpace", "kept", `${words.why} ${words.fix} Until then calls with no company keep going where they go now. The rest of call notes applies.`);
    return rest;
  }
  note(c, "brain", "listen/unmatchedSpace", "kept", `There is no shared space ${slug} here that you can open, so calls with no company keep going where they go now. The rest of call notes applies.`);
  return rest;
}

/**
 * Call notes' space for a company with none (H3b), turned on by the file where this install has it off: only where a new
 * space of the type linked to Fennec companies would let the brain's agent here file a page (Settings, Brain's own check,
 * lib/brain/listen/company-space.ts). Otherwise it is `kept` with why, and only that option is left as it is.
 */
async function makeSpacesHere(c: Ctx, options: Record<string, unknown>, stored: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (options.makeSpaces !== true || listenOptions(stored).makeSpaces) return options;
  const refused = await makeSpacesProblem(c.tx, c.viewer.organisationId, await brainWords(c.tx, c.viewer.organisationId));
  if (!refused) return options;
  const { makeSpaces: _kept, ...rest } = options;
  note(c, "brain", "listen/makeSpaces", "kept", `${refused.why} ${refused.fix} Until then a company with no space is not given one. The rest of call notes applies.`);
  return rest;
}

async function spaceIdBySlug(c: Ctx, slug: string): Promise<string | null> {
  const [row] = await c.tx.select({ id: spaces.id }).from(spaces).where(and(eq(spaces.organisationId, c.viewer.organisationId), eq(spaces.slug, slug), readableSpace(c.viewer)));
  return row?.id ?? null;
}

/** A doc's text through the write path, as the applier (an AI write over MCP, in its session): refused, it throws its words. */
async function writeText(c: Ctx, sp: Tx, pageId: string, markdown: string): Promise<void> {
  const latest = await latestVersion(sp, pageId);
  const digest = createHash("sha256").update(`${pageId}\n${latest?.number ?? 0}\n${markdown}`).digest("hex").slice(0, 40);
  const done = await writePage(
    {
      actor: { id: c.viewer.id, kind: "person" },
      organisationId: c.viewer.organisationId,
      pageId,
      baseVersion: latest?.number ?? null,
      markdown,
      channel: c.by === "mcp" ? "mcp" : "import",
      idempotencyKey: `setup:${digest}`,
      mcpSessionId: c.by === "mcp" ? c.sessionId : null,
      note: "From a setup file",
    },
    sp,
  );
  if (!done.ok) throw done.reason === "forbidden" || done.reason === "proposals-only" ? new AiReachRefusal(done.message) : new Error(done.message);
}

/** A template's change in a savepoint of its own: null when it applied, else its words and whether AI's reach in the space refused it. */
async function templateStep(c: Ctx, fn: (sp: Tx) => Promise<void>): Promise<{ words: string; kind: "kept" | "skipped" } | null> {
  try {
    await c.tx.transaction(fn);
    return null;
  } catch (err) {
    // Over MCP, a template is an AI write: where AI may not save in the space, it waits for a person, as the rest that lets AI do more does.
    return { words: actionError(err, "This install refused it.").error, kind: err instanceof AiReachRefusal && c.by === "mcp" ? "skipped" : "kept" };
  }
}

/** A template page and the pages inside it, made new. Answers its id. */
async function writeTemplatePage(c: Ctx, sp: Tx, spaceId: string, parentId: string | null, page: TemplatePage): Promise<string> {
  const id = await insertPage(sp, { organisationId: c.viewer.organisationId, spaceId, parentId, title: page.title, kind: "doc", madeAsFolder: page.folder, key: page.key });
  await writeText(c, sp, id, page.markdown);
  for (const child of page.pages) await writeTemplatePage(c, sp, spaceId, id, child);
  return id;
}

/** A template page brought to the file's: its title and text, and its pages inside (each found by key or title; a missing one made). Answers what changed. */
async function updateTemplatePage(c: Ctx, sp: Tx, spaceId: string, pageId: string, page: TemplatePage): Promise<string[]> {
  const changed: string[] = [];
  const [row] = await sp.select({ title: pages.title }).from(pages).where(eq(pages.id, pageId));
  if (row && row.title !== page.title) {
    await renamePage(sp, c.viewer, pageId, page.title);
    changed.push(`${page.title}: title`);
  }
  const [latest] = await sp.select({ markdown: versions.markdown }).from(versions).where(eq(versions.pageId, pageId)).orderBy(sql`${versions.number} desc`).limit(1);
  if ((latest?.markdown ?? "") !== page.markdown) {
    await writeText(c, sp, pageId, page.markdown);
    changed.push(`${page.title}: text`);
  }
  const children = await sp.select({ id: pages.id, title: pages.title, key: pages.key }).from(pages).where(and(eq(pages.parentId, pageId), isNull(pages.trashedAt)));
  for (const child of page.pages) {
    const match = children.find((k) => (child.key ? k.key === child.key : k.title === child.title));
    if (match) changed.push(...(await updateTemplatePage(c, sp, spaceId, match.id, child)));
    else {
      await writeTemplatePage(c, sp, spaceId, pageId, child);
      changed.push(`${child.title}: added`);
    }
  }
  return changed;
}

const PRESET_FIELDS = ["name", "description", "verifyEveryVisit", "downloads", "watermark", "print", "expiryDays", "retentionDays"] as const;

async function applyRoomPresets(c: Ctx, wanted: Setup["roomPresets"], slugs: Map<string, string>): Promise<void> {
  const now = await presetsOf(c.tx, c.viewer.organisationId);
  for (const want of wanted) {
    let have = now.find((p) => p.kind === want.kind);
    let added = false;
    if (!have) {
      // One of the other install's own types (0098), not here yet: added under the kind the file names it by.
      const refused = await attempt(c, (sp) => addRoomType(sp, c.viewer, { name: want.name, description: want.description, verifyEveryVisit: want.verifyEveryVisit, downloads: want.downloads, watermark: want.watermark, print: want.print, expiryDays: want.expiryDays, retentionDays: want.retentionDays }, want.kind));
      have = refused ? undefined : (await presetsOf(c.tx, c.viewer.organisationId)).find((p) => p.kind === want.kind);
      if (!have) {
        note(c, "roomPresets", want.kind, "kept", refused ?? "This install refused it.");
        continue;
      }
      added = true;
    }
    const kind = have.kind;
    const fields = differing({ ...want }, have, PRESET_FIELDS);
    const done: string[] = [];
    if (fields.length || !have.saved) {
      const refused = await attempt(c, (sp) =>
        setPreset(sp, c.viewer, kind, { name: want.name, description: want.description, verifyEveryVisit: want.verifyEveryVisit, downloads: want.downloads, watermark: want.watermark, print: want.print, expiryDays: want.expiryDays, retentionDays: want.retentionDays }),
      );
      if (refused) note(c, "roomPresets", want.kind, "kept", refused);
      else done.push(...fields);
    }
    // Its NDA: a page here by the space and the key (else the title) the file names; one not here, or none named (a file
    // whose NDA was not one its exporter could open), leaves the NDA as it is.
    let termsPage: string | null = have.terms?.pageId ?? null;
    if (want.terms) {
      const spaceId = slugs.get(want.terms.space) ?? (await spaceIdBySlug(c, want.terms.space));
      const [page] = spaceId
        ? await c.tx
            .select({ id: pages.id })
            .from(pages)
            .where(and(eq(pages.spaceId, spaceId), isNull(pages.trashedAt), eq(pages.kind, "doc"), want.terms.key ? eq(pages.key, want.terms.key) : eq(pages.title, want.terms.title)))
            .limit(1)
        : [];
      if (!page) c.warnings.push(`The NDA of the room type ${want.name}, ${want.terms.title} in ${want.terms.space}, is not here: the type keeps the NDA it has. Write it here, then apply this setup again.`);
      termsPage = page?.id ?? (have.terms?.pageId ?? null);
    }
    if ((termsPage ?? null) !== (have.terms?.pageId ?? null)) {
      const refused = await attempt(c, (sp) => setPresetTerms(sp, c.viewer, kind, termsPage));
      if (refused) note(c, "roomPresets", want.kind, "kept", `terms: ${refused}`);
      else done.push("terms");
    }
    // Which one new rooms start from, then whether it is offered (0098): the usual one is always offered, so in that order.
    if (want.usual === true && !have.isDefault) {
      const refused = await attempt(c, (sp) => setUsualRoomType(sp, c.viewer, kind));
      if (refused) note(c, "roomPresets", want.kind, "kept", `usual: ${refused}`);
      else done.push("usual");
    }
    if (want.hidden !== undefined && want.hidden !== have.hidden && !(want.usual === true && !want.hidden)) {
      const refused = await attempt(c, (sp) => setRoomTypeOffered(sp, c.viewer, kind, !want.hidden));
      if (refused) note(c, "roomPresets", want.kind, "kept", `hidden: ${refused}`);
      else done.push("hidden");
    }
    const fresh = added || !have.saved;
    if (done.length || added || (!have.saved && !c.changes.some((ch) => ch.part === "roomPresets" && ch.key === want.kind))) note(c, "roomPresets", want.kind, fresh ? "added" : "changed", fresh ? undefined : done.join(", "));
  }
}

async function applyOrganisation(c: Ctx, setup: Setup): Promise<void> {
  const org = c.viewer.organisationId;
  const one = async (part: SetupPart, key: string, kind: SetupChange["kind"], fn: (sp: Tx) => Promise<unknown>, detail?: string) => {
    const refused = await attempt(c, fn);
    note(c, part, key, refused ? "kept" : kind, refused ?? detail);
  };

  if (setup.brand) {
    const [row] = await c.tx.select({ name: brands.name, accent: brands.accent, paper: brands.paper, sha: brands.logoSha256 }).from(brands).where(eq(brands.organisationId, org));
    const want = setup.brand;
    const fields = differing({ name: want.name, accent: want.accent, paper: want.paper }, row ?? { name: null, accent: null, paper: "A4" }, ["name", "accent", "paper"]);
    if (fields.length) await one("brand", "brand", row ? "changed" : "added", (sp) => setBrand(sp, c.viewer, { name: want.name, accent: want.accent, paper: want.paper }), fields.join(", "));
    const bytes = want.logo ? Buffer.from(want.logo.base64, "base64") : null;
    const sha = bytes ? createHash("sha256").update(bytes).digest("hex") : null;
    if (sha !== (row?.sha ?? null)) await one("brand", "logo", bytes ? (row?.sha ? "changed" : "added") : "changed", (sp) => setBrandLogo(sp, c.viewer, bytes));
  }

  if (setup.ask && setup.ask.on !== (await askOn(c.tx, org))) {
    if (setup.ask.on && !person(c)) note(c, "ask", "ask", "skipped", NEEDS_A_PERSON("Switching Ask on"));
    else await one("ask", "ask", "changed", (sp) => setAskOn(sp, c.viewer, setup.ask!.on), setup.ask.on ? "on" : "off");
  }

  // 0052: as Settings, Search switches it. Over MCP too, as set_hybrid_search does (founder): on, the
  // change says what it sends to the embedding model, and where.
  if (setup.search && setup.search.hybrid !== (await hybridOn(c.tx, org))) {
    await one("search", "hybrid", "changed", (sp) => setHybridOn(sp, c.viewer, setup.search!.hybrid), setup.search.hybrid ? `on. ${HYBRID_SENDS}` : "off");
  }

  if (setup.notices) {
    // Against what an admin here set, not what stands by default: the file's choices become this install's own.
    const [row] = await c.tx.select().from(noticeDefaults).where(eq(noticeDefaults.organisationId, org));
    const set = await c.tx.select().from(noticeDefaultChoices).where(eq(noticeDefaultChoices.organisationId, org));
    const want = setup.notices;
    const change: DefaultsChange = {};
    if (want.digestHour !== null && want.digestHour !== (row?.digestHour ?? null)) change.digestHour = want.digestHour;
    if (want.timeZone !== null && want.timeZone !== (row?.timeZone ?? null)) change.timeZone = want.timeZone;
    if (want.waitingEvery !== null && want.waitingEvery !== (row?.waitingEvery ?? null)) change.waitingEvery = want.waitingEvery;
    if (want.waitingOverdueDays !== null && want.waitingOverdueDays !== (row?.waitingOverdueDays ?? null)) change.waitingOverdueDays = want.waitingOverdueDays;
    const choices: Partial<Record<Topic, { inbox: boolean; email: "now" | "digest" | "off" }>> = {};
    for (const topic of TOPICS) {
      const t = want.topics[topic];
      const stored = set.find((r) => r.topic === topic);
      if (t && (!stored || t.inbox !== stored.inbox || t.email !== stored.emailWhen)) choices[topic] = t;
    }
    if (Object.keys(choices).length) change.choices = choices;
    const fields = [
      ...(change.digestHour !== undefined ? ["digestHour"] : []),
      ...(change.timeZone !== undefined ? ["timeZone"] : []),
      ...(change.waitingEvery !== undefined ? ["waitingEvery"] : []),
      ...(change.waitingOverdueDays !== undefined ? ["waitingOverdueDays"] : []),
      ...Object.keys(choices),
    ];
    if (fields.length) await one("notices", "notices", "changed", (sp) => setOrganisationDefaults(sp, c.viewer, change), fields.join(", "));
  }

  const switches = await suiteSwitches(c.tx, org);
  for (const prefix of SUITE_PREFIXES) {
    const on = setup.suiteLinks[prefix];
    const app = appForPrefix(prefix);
    if (on === undefined || switches[app] === on) continue;
    await one("suiteLinks", prefix, "changed", (sp) => setSuiteLinks(sp, c.viewer, app, on), on ? "on" : "off");
  }

  if (setup.fennec) {
    const email = setup.fennec.defaultManager;
    const [who] = email
      ? await c.tx.select({ id: users.id }).from(users).where(and(eq(users.organisationId, org), sql`lower(${users.email}) = ${email.toLowerCase()}`, eq(users.kind, "person"), isNull(users.deactivatedAt)))
      : [];
    const [row] = await c.tx.select({ id: fennecSettings.defaultManagerId }).from(fennecSettings).where(eq(fennecSettings.organisationId, org));
    if (email && !who) note(c, "fennec", "defaultManager", "kept", `Nobody active here has the address ${email}, so whoever manages Fennec's new spaces stays as it is.`);
    else if ((who?.id ?? null) !== (row?.id ?? null)) await one("fennec", "defaultManager", "changed", (sp) => setDefaultManager(sp, c.viewer, who?.id ?? null), email ?? "the oldest active manager");
  }
}

/**
 * The options that let AI do more, by part: a switch turned on (`on`), or a limit raised (`raised`), each compared with
 * what the part does now (its reader fills a default). Every other option, a schedule, a folder or a lead time, and
 * every change the other way, always apply.
 */
export const AI_WIDENING_OPTIONS: { [C in BrainCapability]?: { now: (raw: Record<string, unknown>) => Record<string, unknown>; widens: Record<string, "on" | "raised" | { to: string | boolean; why: string }> } } = {
  // Not what AI may do but who reads (H3): every call matched to a company puts the notes of calls some people could
  // not open in Arctic in front of every reader of that company's space. A person's choice all the same. And a space
  // for a company with none (H3b) lets the brain make spaces, each read by everyone its type's new spaces let in.
  listen: {
    now: (raw) => ({ ...listenOptions(raw) }),
    widens: {
      calls: { to: "matched", why: "makes the notes of calls some people could not open in Arctic readable by every reader of their company's space" },
      makeSpaces: { to: true, why: "lets the brain make a space for each company a call names that has none, and puts the notes of those calls in front of everyone a new space of that type lets in" },
    },
  },
  followup: { now: (raw) => ({ ...followupOptions(raw) }), widens: { onQuestion: "on", onFinished: "on" } },
  // `suggest` is read as off where it was never set (no `fresh`): over MCP, switching it on is a person's either way.
  garden: { now: (raw) => ({ ...gardenOptions(raw) }), widens: { aiFixes: "on", openMax: "raised", suggest: "on" } },
  // H6: each trigger that starts a run of the overview pages (a model call and a page written).
  // `showStage`: not what AI may do but who reads a deal's stage, a person's choice all the same.
  page: { now: (raw) => ({ ...pageOptions(raw) }), widens: { onCall: "on", onSent: "on", daily: "on", showStage: { to: true, why: "puts each deal's stage in Fennec in front of every reader of its space's overview page, including people Fennec would not show the deal to" } } },
  // H11: switching a moment on makes the brain act on another product's events; one that files where more people read
  // says who (MOMENT_WIDENS).
  moments: { now: (raw) => ({ ...momentOptions(raw) }), widens: Object.fromEntries(MOMENT_IDS.map((m) => [m, MOMENT_WIDENS[m] ? { to: true, why: MOMENT_WIDENS[m]! } : "on"])) },
};

/** Whether setting `option` of `capability` to `value` lets AI do more (or more people read) than the part's `raw` options do now. */
function widensOption(capability: BrainCapability, raw: Record<string, unknown>, option: string, value: unknown): boolean {
  const rule = AI_WIDENING_OPTIONS[capability];
  const how = rule?.widens[option];
  if (!rule || !how) return false;
  const now = rule.now(raw)[option];
  if (typeof how === "object") return value === how.to && now !== how.to;
  return how === "on" ? value === true && now === false : typeof value === "number" && typeof now === "number" && value > now;
}

/**
 * The brain (0064), through Settings, Brain's own calls (`setOrgBrain`, and `setSpaceBrain` for a space's switches),
 * under their rights and checks and audited as they audit. Switching a part on, for the organisation or in a space,
 * raising its cap, and an option in `AI_WIDENING_OPTIONS` turned on or raised let AI do more. Over MCP a raised cap and
 * an option that only lets AI do more are `skipped`, the rest of the part's change applying; switching a part on and an
 * option that widens who reads apply there as on screen. Switching one off and lowering a cap or an option always apply.
 */
async function applyBrain(c: Ctx, brain: Setup["brain"], slugs: Map<string, string>): Promise<void> {
  if (!brain) return;
  const now = await orgSwitches(c.tx, c.viewer.organisationId);
  const stored = await c.tx.select({ capability: brainSettings.capability, runCap: brainSettings.runCap, options: brainSettings.options }).from(brainSettings).where(eq(brainSettings.organisationId, c.viewer.organisationId));
  for (const capability of BRAIN_CAPABILITIES) {
    const want = brain.parts[capability];
    if (!want) continue;
    const have = now[capability];
    const row = stored.find((r) => r.capability === capability);
    const name = `"${CAPABILITIES[capability].name}"`;
    const change: OrgChange = {};
    const fields: string[] = [];
    if (want.on !== undefined && want.on !== have.on) {
      change.on = want.on;
      fields.push(want.on ? "on" : "off");
    }
    // A cap left out, or null, leaves this install's own, as a type's staleness does.
    if (want.cap != null && want.cap !== (row?.runCap ?? null)) {
      if (want.cap > have.cap && !person(c)) note(c, "brain", capability, "skipped", NEEDS_A_PERSON(`Raising the cap of ${name} to ${want.cap} steps a run (it is ${have.cap})`));
      else {
        change.cap = want.cap;
        fields.push("cap");
      }
    }
    const wanted = capability === "listen" ? await makeSpacesHere(c, await unmatchedSpaceHere(c, want.options ?? {}, slugs), row?.options ?? {}) : (want.options ?? {});
    const options = Object.fromEntries(Object.entries(wanted).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(row?.options[k] ?? null)));
    for (const [k, v] of Object.entries(options)) {
      if (person(c) || !widensOption(capability, row?.options ?? {}, k, v)) continue;
      // What widens who reads (an option that says `why`) is the manager's choice over MCP as on screen.
      if (typeof AI_WIDENING_OPTIONS[capability]!.widens[k] === "object") continue;
      const what = `Setting ${k} of ${name} to ${JSON.stringify(v)} (it is ${JSON.stringify(AI_WIDENING_OPTIONS[capability]!.now(row?.options ?? {})[k])})`;
      note(c, "brain", capability, "skipped", NEEDS_A_PERSON(what));
      delete options[k];
    }
    if (Object.keys(options).length) {
      change.options = options;
      fields.push(...Object.keys(options));
    }
    if (!fields.length) continue;
    const refused = await attempt(c, (sp) => setOrgBrain(sp, c.viewer, capability, change));
    note(c, "brain", capability, refused ? "kept" : "changed", refused ?? fields.join(", "));
  }
  for (const [slug, choices] of Object.entries(brain.spaces)) {
    const spaceId = slugs.get(slug) ?? (await spaceIdBySlug(c, slug));
    if (!spaceId) {
      note(c, "brain", slug, "kept", `There is no space ${slug} here that you can open.`);
      continue;
    }
    const have = await spaceChoices(c.tx, spaceId);
    for (const capability of BRAIN_CAPABILITIES) {
      const on = choices[capability];
      if (on === undefined || have[capability] === on) continue;
      const key = `${slug}/${capability}`;
      const refused = await attempt(c, (sp) => setSpaceBrain(sp, c.viewer, spaceId, capability, on));
      note(c, "brain", key, refused ? "kept" : "changed", refused ?? (on ? "on" : "off"));
    }
  }
}
