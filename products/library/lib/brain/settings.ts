/**
 * The brain's switches (B1; 0064, 0081). Every part of the brain is a capability with one switch for the
 * organisation (an admin's) and one per space (its managers'), and nothing else decides whether it runs there.
 *
 * - **Defaults, ruling D4.** A part with no switch of its own follows `organisations.
 *   brain_on_by_default` (0064): true for an organisation made after 0064, a fresh install's among them, so every part
 *   is on and can be switched off; NULL for every organisation already there, so an upgrade switches nothing on. A
 *   space with no row of its own follows the organisation. An organisation made also starts with
 *   the options that connect it chosen (every matched call, a space for a company with none, the deal's stage, every
 *   moment: ./automatic.ts); the readers' defaults below are unchanged, so no other organisation moves.
 * - **Capped per run.** Each capability's cap is the most steps one run takes, a step being one thing it writes or
 *   one call to the model; an admin sets it, and the capability's default holds until they do.
 * - **Who switches.** The organisation's switches are a person admin's. A space's are its managers': a person may
 *   switch a part on or off; an agent managing a space may only switch one off, as an agent may only make a page more
 *   restricted (lib/pages/classification.ts): what AI may do is widened by a person.
 * - **AI.** A capability that needs a model (`ai: "required"`) is off where AI is off, and says so with the box's own
 *   words (`AI_OFF`); one that uses it only for an extra (`"optional"`) runs without it. Library keeps no budget: a
 *   run spends inside Admin's limits for Library, or the operator's own account (lib/brain/ai.ts).
 *
 * Each change is audited (`brain.switch`, `brain.space_switch`) and an unchanged one writes nothing.
 */
import { LIBRARY_CALL_CHOICES, type LibraryCallChoice } from "@codefox/shared/contracts/library-arctic.ts";
import { and, eq, sql } from "drizzle-orm";
import { aiWaits } from "@/lib/ai/status";
import { AI_OFF } from "@/lib/ai/mode";
import { env, type Env } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";
import { audit, BRAIN_CAPABILITIES, brainSettings, brainSpaceSettings, organisations, spaces, users, type BrainCapability } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { getSpace, requireSpaceRight, type Viewer } from "@/lib/spaces/access";
import { companyType } from "@/lib/spaces/types";
import { inSentence } from "@/components/shell/rail-sections";
import { checkGardenOptions } from "./garden/options";
import { namedIdentity } from "./identity";
import { brainFiling, brainFilingWords, brainViewer } from "./listen/may-file";
import { checkMomentOptions } from "./moments/registry";

export { BRAIN_CAPABILITIES, type BrainCapability };

/**
 * How the brain's screens name the spaces it files calls into and briefs: in the organisation's own word for the type
 * linked to Fennec companies ("client space", "matter space"), or plain "space" while no type is linked. It follows a
 * possessive in many sentences ("that company's space", "its client's space"), so the fallback names no owner itself:
 * "company's space" read "that company's company's space". Never a fixed type's name: a type's words are its
 * organisation's configuration (0043).
 */
export interface BrainWords {
  space: string;
  /** The type's own noun ("Client"), where the type linked to Fennec companies is for one outside party; null otherwise. */
  party?: string | null;
}

export async function brainWords(db: DbOrTx, organisationId: string): Promise<BrainWords> {
  const type = await companyType(db, organisationId);
  return { space: type ? `${inSentence(type.singular)} space` : "space", party: type?.forOneParty ? type.singular : null };
}

export interface CapabilityInfo {
  /** What a sentence calls it. */
  name: string;
  /** What a screen's heading calls it, in the organisation's words, where that differs from `name` (H6: "Client pages"). */
  title?: (words: BrainWords) => string;
  /** One sentence: what it does, in the organisation's words for its spaces. */
  what: (words: BrainWords) => string;
  /** Whether it needs a model to run at all, uses one only for an extra, or never. */
  ai: "required" | "optional" | "none";
  /** The most steps one run takes until an admin sets another cap. */
  defaultCap: number;
}

/**
 * Every capability. The builders of B3, B4 and B5 fill in their own behaviour; the names, defaults and switches are
 * here so that every screen and tool says the same thing.
 */
export const CAPABILITIES: Record<BrainCapability, CapabilityInfo> = {
  listen: { name: "Call notes", what: (w) => `A call shared with the organisation in Arctic becomes a page in its ${w.space}, linked to the deal.`, ai: "none", defaultCap: 20 },
  followup: { name: "Follow-up drafts", what: () => "When a reader finishes a room or asks a question in it, a reply is drafted for the room's owner, never sent.", ai: "required", defaultCap: 10 },
  brief: { name: "Briefings", what: (w) => `Before a meeting, or on demand: a page in the ${w.space} with the last calls and what changed, and what was sent, read and asked for the people who may see its rooms.`, ai: "optional", defaultCap: 5 },
  garden: { name: "Gardener", what: () => "Finds stale, duplicate, unlinked and contradicting pages and suggests fixes, with a short health note.", ai: "optional", defaultCap: 20 },
  page: {
    name: "Overview pages",
    title: (w) => (w.party ? `${w.party} pages` : "Overview pages"),
    what: (w) =>
      `One page in each ${w.party ? `${inSentence(w.party)} space` : "space for one outside party"} saying where things stand: the stage, who decides, what they asked for, what was suggested and sent, what is open, and a dated timeline, each line citing its source. Kept as calls are filed and versions sent; a change to what a person wrote, or to what the brain wrote before, is suggested, never made.`,
    ai: "required",
    defaultCap: 6,
  },
  // H11: each moment is an option of its own, whatever this part's default: off where nobody chose,
  // on from the start for an organisation made (./automatic.ts).
  moments: { name: "Moments", what: () => "When something happens in another product of the suite, the brain acts on it here: one moment for each kind of event, each with a switch of its own.", ai: "none", defaultCap: 5 },
};

/** What a screen's heading calls a part, in the organisation's words. */
export const partTitle = (capability: BrainCapability, words: BrainWords): string => CAPABILITIES[capability].title?.(words) ?? CAPABILITIES[capability].name;

export const isCapability = (v: unknown): v is BrainCapability => typeof v === "string" && (BRAIN_CAPABILITIES as readonly string[]).includes(v);

/** The highest cap an admin may set. */
export const MAX_RUN_CAP = 500;

export interface ListenOptions {
  /** The title of the folder call pages go under in each space it files calls into (made when first needed). */
  folder: string;
  /** How many days a call with no space to go to waits to be placed, then is forgotten. */
  waitingDays: number;
  /**
   * Which calls Arctic sends (0076, H3): `shared`, those shared with the whole organisation (what an organisation
   * with no choice of its own reads; one made starts with `matched` chosen,./automatic.ts), or `matched`, also every call not shared that has someone on it Fennec files
   * under a company, which is then filed in that company's space for every reader of it. Arctic is told (./listen/
   * arctic.ts), and Library refuses a call not shared unless this says `matched`.
   */
  calls: LibraryCallChoice;
  /** The space a call shared with the organisation goes to when it matches no company; null: it waits, then is forgotten. */
  unmatchedSpaceId: string | null;
  /**
   * When Fennec files someone on a call under a company with no space here, the brain gives that company one (H3b,
   * ./listen/company-space.ts): once, ever, of the type linked to Fennec companies, with that type's defaults. Off where
   * nobody chose (an organisation made starts with it on,./automatic.ts): it makes spaces, and a
   * call's notes readable by every reader of a new one, so it is a person admin's choice, never an agent's
   * (`AI_WIDENING_OPTIONS`, lib/setup/apply.ts).
   */
  makeSpaces: boolean;
}

export const LISTEN_DEFAULTS: ListenOptions = { folder: "Calls", waitingDays: 14, calls: "shared", unmatchedSpaceId: null, makeSpaces: false };
export const MAX_WAITING_DAYS = 90;

const isCallChoice = (v: unknown): v is LibraryCallChoice => typeof v === "string" && (LIBRARY_CALL_CHOICES as readonly string[]).includes(v);

/** A capability's options as stored, read with its defaults; anything unreadable is the default. */
export function listenOptions(raw: Record<string, unknown> | null | undefined): ListenOptions {
  const folder = typeof raw?.folder === "string" && raw.folder.trim() ? raw.folder.trim().slice(0, 200) : LISTEN_DEFAULTS.folder;
  const days = raw?.waitingDays;
  const waitingDays = typeof days === "number" && Number.isInteger(days) && days >= 1 && days <= MAX_WAITING_DAYS ? days : LISTEN_DEFAULTS.waitingDays;
  const calls = isCallChoice(raw?.calls) ? raw.calls : LISTEN_DEFAULTS.calls;
  const unmatchedSpaceId = typeof raw?.unmatchedSpaceId === "string" && raw.unmatchedSpaceId ? raw.unmatchedSpaceId : null;
  const makeSpaces = raw?.makeSpaces === true;
  return { folder, waitingDays, calls, unmatchedSpaceId, makeSpaces };
}

/**
 * What each choice of `calls` does, as a screen and `describe_brain` say it. The words for `matched` are the privacy
 * consequence, stated where the choice is made: they never say less than what happens.
 */
export const CALL_CHOICE_WORDS: Record<LibraryCallChoice, (w: BrainWords) => string> = {
  shared: () => "Calls shared with the whole organisation in Arctic. A call its people kept to themselves never leaves Arctic.",
  matched: (w) =>
    `Also every call not shared with the whole organisation that has someone on it whom Fennec files under a company. Its notes, decisions and action items become a page in that company's ${w.space}, which every reader of that space can read, including people who could not open the call in Arctic. Such a call never goes to the space for calls with no company. Transcripts stay in Arctic.`,
};

/** What naming a space for calls with no company does, in words. */
export const UNMATCHED_WORDS =
  "A call shared with the whole organisation that has nobody from outside on it, or nobody Fennec files under a company with a space here, becomes a page in this space, which every reader of it can read. Unset, such a call waits for its days and is forgotten.";

export interface FollowupOptions {
  /** Draft when a reader asks a question in a room. */
  onQuestion: boolean;
  /** Draft when a reader's visit ends with every item the room shows them read. */
  onFinished: boolean;
  /** At most one draft a reader is made on its own in this many hours; a person asking for one is never held. */
  quietHours: number;
}

export const FOLLOWUP_DEFAULTS: FollowupOptions = { onQuestion: true, onFinished: true, quietHours: 24 };
export const MAX_QUIET_HOURS = 168;

export function followupOptions(raw: Record<string, unknown> | null | undefined): FollowupOptions {
  const hours = raw?.quietHours;
  return {
    onQuestion: typeof raw?.onQuestion === "boolean" ? raw.onQuestion : FOLLOWUP_DEFAULTS.onQuestion,
    onFinished: typeof raw?.onFinished === "boolean" ? raw.onFinished : FOLLOWUP_DEFAULTS.onFinished,
    quietHours: typeof hours === "number" && Number.isInteger(hours) && hours >= 0 && hours <= MAX_QUIET_HOURS ? hours : FOLLOWUP_DEFAULTS.quietHours,
  };
}

function checkFollowupOptions(raw: Record<string, unknown>): Record<string, unknown> | string {
  const extra = Object.keys(raw).filter((k) => k !== "onQuestion" && k !== "onFinished" && k !== "quietHours");
  if (extra.length) return `Follow-up drafts take onQuestion, onFinished and quietHours, not ${extra.join(", ")}.`;
  const out: Record<string, unknown> = {};
  for (const k of ["onQuestion", "onFinished"] as const) {
    if (!(k in raw)) continue;
    if (typeof raw[k] !== "boolean") return `${k} is true or false.`;
    out[k] = raw[k];
  }
  if ("quietHours" in raw) {
    const h = raw.quietHours;
    if (typeof h !== "number" || !Number.isInteger(h) || h < 0 || h > MAX_QUIET_HOURS) return `quietHours is a whole number of hours, 0 to ${MAX_QUIET_HOURS}.`;
    out.quietHours = h;
  }
  return out;
}

export interface BriefOptions {
  /** The title of the folder briefings go under in each space it briefs (made when first needed). */
  folder: string;
  /** How long before a meeting its briefing is made. */
  leadMinutes: number;
}

export const BRIEF_DEFAULTS: BriefOptions = { folder: "Briefings", leadMinutes: 60 };
export const MIN_LEAD_MINUTES = 15;
export const MAX_LEAD_MINUTES = 24 * 60;

export function briefOptions(raw: Record<string, unknown> | null | undefined): BriefOptions {
  const folder = typeof raw?.folder === "string" && raw.folder.trim() ? raw.folder.trim().slice(0, 200) : BRIEF_DEFAULTS.folder;
  const lead = raw?.leadMinutes;
  const leadMinutes = typeof lead === "number" && Number.isInteger(lead) && lead >= MIN_LEAD_MINUTES && lead <= MAX_LEAD_MINUTES ? lead : BRIEF_DEFAULTS.leadMinutes;
  return { folder, leadMinutes };
}

function checkBriefOptions(raw: Record<string, unknown>): Record<string, unknown> | string {
  const extra = Object.keys(raw).filter((k) => k !== "folder" && k !== "leadMinutes");
  if (extra.length) return `Briefings take folder and leadMinutes, not ${extra.join(", ")}.`;
  const out: Record<string, unknown> = {};
  if ("folder" in raw) {
    if (typeof raw.folder !== "string" || !raw.folder.trim() || raw.folder.trim().length > 200) return "folder is a title of 1 to 200 characters.";
    out.folder = raw.folder.trim();
  }
  if ("leadMinutes" in raw) {
    const m = raw.leadMinutes;
    if (typeof m !== "number" || !Number.isInteger(m) || m < MIN_LEAD_MINUTES || m > MAX_LEAD_MINUTES) return `leadMinutes is a whole number of minutes before a meeting, ${MIN_LEAD_MINUTES} to ${MAX_LEAD_MINUTES}.`;
    out.leadMinutes = m;
  }
  return out;
}

export interface PageOptions {
  /** Refresh a space's page after a call is filed there. */
  onCall: boolean;
  /** Refresh it after a version of one of the space's pages is sent (a room, a pinned share, a send recorded). */
  onSent: boolean;
  /** Refresh it once a day where anything in the space changed since it was last kept. */
  daily: boolean;
  /**
   * Write the deal's stage in Fennec, and whether it was won or lost, on the page (and tell the model it). Off where
   * nobody chose (an organisation made starts with it on,./automatic.ts), and a person's to turn
   * on, never an agent's: the page is every reader's, and Fennec shows a deal only to whom it lets.
   */
  showStage: boolean;
}

export const PAGE_DEFAULTS: PageOptions = { onCall: true, onSent: true, daily: true, showStage: false };
const PAGE_KEYS = ["onCall", "onSent", "daily", "showStage"] as const;

/** What `showStage` does, as Settings, Brain and `describe_brain` say it: never less than what happens. */
export const STAGE_WORDS = (w: BrainWords): string =>
  `Writes the deal's stage in Fennec, and whether it was won or lost, on the overview page of each ${w.party ? `${inSentence(w.party)} space` : "space for one outside party"}, which every reader of that space reads, including people Fennec would not show the deal to; with the moment "Deal stage changes" on, also each won deal and the day it was won, under Delivery. Off, the page links the deal and says nothing of it.`;

export function pageOptions(raw: Record<string, unknown> | null | undefined): PageOptions {
  const out = { ...PAGE_DEFAULTS };
  for (const k of PAGE_KEYS) if (typeof raw?.[k] === "boolean") out[k] = raw[k] as boolean;
  return out;
}

function checkPageOptions(raw: Record<string, unknown>): Record<string, unknown> | string {
  const extra = Object.keys(raw).filter((k) => !(PAGE_KEYS as readonly string[]).includes(k));
  if (extra.length) return `Overview pages take onCall, onSent, daily and showStage, not ${extra.join(", ")}.`;
  const out: Record<string, unknown> = {};
  for (const k of PAGE_KEYS) {
    if (!(k in raw)) continue;
    if (typeof raw[k] !== "boolean") return `${k} is true or false.`;
    out[k] = raw[k];
  }
  return out;
}

/**
 * The options a change may set, checked: the keys each capability reads, nothing else. A later capability adds its
 * own case here, with its keys; until then it takes none.
 */
export function checkOptions(capability: BrainCapability, raw: Record<string, unknown>): Record<string, unknown> | string {
  const keys = Object.keys(raw);
  if (capability === "followup") return checkFollowupOptions(raw);
  if (capability === "brief") return checkBriefOptions(raw);
  if (capability === "garden") return checkGardenOptions(raw);
  if (capability === "page") return checkPageOptions(raw);
  if (capability === "moments") return checkMomentOptions(raw);
  const extra = keys.filter((k) => k !== "folder" && k !== "waitingDays" && k !== "calls" && k !== "unmatchedSpaceId" && k !== "makeSpaces");
  if (extra.length) return `Call notes take folder, waitingDays, calls, unmatchedSpaceId and makeSpaces, not ${extra.join(", ")}.`;
  const out: Record<string, unknown> = {};
  if ("folder" in raw) {
    if (typeof raw.folder !== "string" || !raw.folder.trim() || raw.folder.trim().length > 200) return "folder is a title of 1 to 200 characters.";
    out.folder = raw.folder.trim();
  }
  if ("waitingDays" in raw) {
    const d = raw.waitingDays;
    if (typeof d !== "number" || !Number.isInteger(d) || d < 1 || d > MAX_WAITING_DAYS) return `waitingDays is a whole number of days, 1 to ${MAX_WAITING_DAYS}.`;
    out.waitingDays = d;
  }
  if ("calls" in raw) {
    if (!isCallChoice(raw.calls)) return `calls is ${LIBRARY_CALL_CHOICES.map((c) => `"${c}"`).join(" or ")}.`;
    out.calls = raw.calls;
  }
  if ("unmatchedSpaceId" in raw) {
    const id = raw.unmatchedSpaceId;
    if (id !== null && (typeof id !== "string" || !/^spc_[A-Za-z0-9]{1,40}$/.test(id))) return "unmatchedSpaceId is a space's id, or null for none.";
    out.unmatchedSpaceId = id;
  }
  if ("makeSpaces" in raw) {
    if (typeof raw.makeSpaces !== "boolean") return "makeSpaces is true or false.";
    out.makeSpaces = raw.makeSpaces;
  }
  return out;
}

/**
 * The space an admin names for calls with no company: one they can read, shared, and not a mirror, where the brain's
 * agent, once one is named, can file a page (./listen/may-file.ts): never one that would leave every call waiting.
 */
async function checkUnmatchedSpace(db: DbOrTx, admin: Viewer, spaceId: string): Promise<void> {
  const space = await getSpace(db, admin, { id: spaceId });
  if (!space) throw new BrainSettingRefused("That space is not one you can open here.");
  if (space.kind !== "shared") throw new BrainSettingRefused("Calls go to a shared space: not a personal space or a mirror.");
  const agent = await namedIdentity(db, admin.organisationId);
  const how = agent ? await brainFiling(db, brainViewer(admin.organisationId, agent.userId), space.id) : "version";
  if (how !== "version" && how !== "proposal") {
    const words = brainFilingWords(how, space.name);
    throw new BrainSettingRefused(`Calls with no company cannot go to ${space.name}. ${words.why} ${words.fix}`, words.fix, words.who, space.id);
  }
}

/**
 * Switching on a space for a company with none (H3b): only where a new space of the type linked to Fennec companies
 * would let the brain's agent, once one is named, file a page (./listen/may-file.ts, on a space made and rolled back):
 * never a switch that would make no space and leave every such call waiting.
 */
async function checkMakeSpaces(db: DbOrTx, admin: Viewer): Promise<void> {
  const { makeSpacesProblem } = await import("./listen/company-space");
  const refused = await makeSpacesProblem(db, admin.organisationId, await brainWords(db, admin.organisationId));
  if (refused) throw new BrainSettingRefused(`A space cannot be made for a company with none: ${refused.why} ${refused.fix}`, refused.fix, refused.who);
}

export interface OrgSwitch {
  capability: BrainCapability;
  on: boolean;
  cap: number;
  options: Record<string, unknown>;
  /** Whether an admin set it; false is the organisation's default (`brain_on_by_default`). */
  set: boolean;
}

/** Whether a part with no switch of its own is on: an organisation made after 0064, never one from before it. */
async function onByDefault(db: DbOrTx, organisationId: string): Promise<boolean> {
  const [org] = await db.select({ on: organisations.brainOnByDefault }).from(organisations).where(eq(organisations.id, organisationId));
  return org?.on === true;
}

export async function orgSwitches(db: DbOrTx, organisationId: string): Promise<Record<BrainCapability, OrgSwitch>> {
  const rows = await db.select().from(brainSettings).where(eq(brainSettings.organisationId, organisationId));
  const fallback = await onByDefault(db, organisationId);
  const out = {} as Record<BrainCapability, OrgSwitch>;
  for (const capability of BRAIN_CAPABILITIES) {
    const row = rows.find((r) => r.capability === capability);
    out[capability] = { capability, on: row ? row.enabled : fallback, cap: row?.runCap ?? CAPABILITIES[capability].defaultCap, options: row?.options ?? {}, set: !!row };
  }
  return out;
}

export async function orgSwitch(db: DbOrTx, organisationId: string, capability: BrainCapability): Promise<OrgSwitch> {
  return (await orgSwitches(db, organisationId))[capability];
}

/** A space's own choices, by capability; a capability it has not chosen for is absent (it follows the organisation). */
export async function spaceChoices(db: DbOrTx, spaceId: string): Promise<Partial<Record<BrainCapability, boolean>>> {
  const rows = await db.select({ capability: brainSpaceSettings.capability, enabled: brainSpaceSettings.enabled }).from(brainSpaceSettings).where(eq(brainSpaceSettings.spaceId, spaceId));
  return Object.fromEntries(rows.map((r) => [r.capability, r.enabled]));
}

/** Why a capability does not run, organisation-wide or in one space. */
export type OffReason = "switched-off" | "space-off" | "ai-off";

export const OFF_WORDS: Record<OffReason, string> = {
  "switched-off": "Switched off for the organisation. A manager can switch it on in Settings, Brain.",
  "space-off": "Switched off in this space by its managers.",
  "ai-off": `${AI_OFF} Connected without an AI key in Foxden Admin, it waits until one is added there.`,
};

/**
 * Whether a capability runs for the organisation and, given one, in that space: null when it does, else why not.
 * The organisation's switch comes first, so switching it off stops every space at once. A capability that needs a
 * model waits ("ai-off") while AI is off or Admin holds no key for it, so no run starts only to fail.
 */
export async function whyOff(db: DbOrTx, organisationId: string, capability: BrainCapability, spaceId: string | null = null, e: Env = env(), fetchImpl?: typeof fetch): Promise<OffReason | null> {
  if (!(await orgSwitch(db, organisationId, capability)).on) return "switched-off";
  if (CAPABILITIES[capability].ai === "required" && (await aiWaits({ env: e, ...(fetchImpl ? { fetchImpl } : {}) }))) return "ai-off";
  if (spaceId && (await spaceChoices(db, spaceId))[capability] === false) return "space-off";
  return null;
}

export class BrainSettingRefused extends Error {
  /** What would let it, who can, and the space it is about, where the message alone does not say (set_brain's refusal carries them). */
  constructor(
    message: string,
    readonly fix: string | null = null,
    readonly who: "admins" | "space-managers" | null = null,
    readonly spaceId: string | null = null,
  ) {
    super(message);
  }
}

async function personKind(db: DbOrTx, viewer: Viewer): Promise<"person" | "agent" | null> {
  const [row] = await db.select({ kind: users.kind }).from(users).where(and(eq(users.id, viewer.id), eq(users.organisationId, viewer.organisationId)));
  return (row?.kind as "person" | "agent" | undefined) ?? null;
}

export interface OrgChange {
  on?: boolean;
  /** null: back to the capability's default. */
  cap?: number | null;
  options?: Record<string, unknown>;
}

/**
 * An admin's change to one capability for the organisation: on or off, its cap, its options (merged into what is
 * set). Refused for anyone but a person admin. Answers whether anything changed.
 */
export async function setOrgBrain(db: DbOrTx, admin: Viewer, capability: BrainCapability, change: OrgChange): Promise<boolean> {
  if (admin.role !== "admin" || (await personKind(db, admin)) !== "person") throw new BrainSettingRefused("Only a manager, a person, changes the brain for the organisation.");
  if (change.cap !== undefined && change.cap !== null && (!Number.isInteger(change.cap) || change.cap < 1 || change.cap > MAX_RUN_CAP)) {
    throw new BrainSettingRefused(`A cap is a whole number of steps per run, 1 to ${MAX_RUN_CAP}.`);
  }
  const options = change.options ? checkOptions(capability, change.options) : {};
  if (typeof options === "string") throw new BrainSettingRefused(options);
  return db.transaction(async (tx) => {
    // Two changes to one switch at once are taken one after the other.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`brain:${admin.organisationId}:${capability}`}))`);
    const [row] = await tx.select().from(brainSettings).where(and(eq(brainSettings.organisationId, admin.organisationId), eq(brainSettings.capability, capability)));
    const was = { enabled: row ? row.enabled : await onByDefault(tx, admin.organisationId), runCap: row?.runCap ?? null, options: row?.options ?? {} };
    const next = { enabled: change.on ?? was.enabled, runCap: change.cap === undefined ? was.runCap : change.cap, options: { ...was.options, ...options } };
    // Call notes' two checks (H3, H3b) ask only of what this change makes the part do once on: a space for calls with no
    // company, or a space for a company with none, newly chosen while it is on, or chosen already as it is switched on.
    // Never of a change that leaves the part off, nor of the same choice saved again (Settings, Brain posts both with every
    // save), so a type or a space narrowed since never stops an admin switching call notes off (H7 review).
    if (capability === "listen" && next.enabled) {
      const [before, after] = [listenOptions(was.options), listenOptions(next.options)];
      if (after.unmatchedSpaceId && (after.unmatchedSpaceId !== before.unmatchedSpaceId || !was.enabled)) await checkUnmatchedSpace(tx, admin, after.unmatchedSpaceId);
      if (after.makeSpaces && (!before.makeSpaces || !was.enabled)) await checkMakeSpaces(tx, admin);
    }
    if (next.enabled === was.enabled && next.runCap === was.runCap && JSON.stringify(next.options) === JSON.stringify(was.options)) return false;
    const set = { ...next, updatedBy: admin.id, updatedAt: new Date() };
    await tx.insert(brainSettings).values({ organisationId: admin.organisationId, capability, ...set }).onConflictDoUpdate({ target: [brainSettings.organisationId, brainSettings.capability], set });
    await tx.insert(audit).values({
      id: newId("aud"),
      organisationId: admin.organisationId,
      actorId: admin.id,
      action: "brain.switch",
      subjectKind: "organisation",
      subjectId: admin.organisationId,
      detail: { capability, on: next.enabled, cap: next.runCap, options: Object.keys(options) },
    });
    // Which calls arrive and where those with no company go (H3): Arctic is told, and waiting calls are asked about again.
    if (capability === "listen") {
      const { listenChanged } = await import("./listen/changed");
      await listenChanged(tx, admin.organisationId, { on: was.enabled, options: listenOptions(was.options) }, { on: next.enabled, options: listenOptions(next.options) }, set.updatedAt);
    }
    // Which events Library asks Admin for follows what is switched on (H11): Admin is told, by a job.
    if (capability === "moments") {
      const { momentsChanged } = await import("./moments/subscribe");
      await momentsChanged(tx, admin.organisationId, { on: was.enabled, options: was.options }, { on: next.enabled, options: next.options }, set.updatedAt);
    }
    return true;
  });
}

/**
 * A space's managers switch one capability on or off in their space, under the space's row lock, re-checking the
 * right there, as every space setting is (lib/spaces/write.ts). A person managing it may do either; an agent managing
 * it may only switch a part off. Answers whether it changed.
 */
export async function setSpaceBrain(db: DbOrTx, viewer: Viewer, spaceId: string, capability: BrainCapability, on: boolean): Promise<boolean> {
  return db.transaction(async (tx) => {
    await tx.select({ id: spaces.id }).from(spaces).where(eq(spaces.id, spaceId)).for("update");
    await requireSpaceRight(tx, viewer, spaceId, "manage");
    if (on && (await personKind(tx, viewer)) !== "person") throw new BrainSettingRefused("An agent may switch a part of the brain off in a space, never on: a person who manages the space switches it on.");
    const was = (await spaceChoices(tx, spaceId))[capability];
    if (was === on) return false;
    const set = { enabled: on, updatedBy: viewer.id, updatedAt: new Date() };
    await tx.insert(brainSpaceSettings).values({ organisationId: viewer.organisationId, spaceId, capability, ...set }).onConflictDoUpdate({ target: [brainSpaceSettings.spaceId, brainSpaceSettings.capability], set });
    await tx.insert(audit).values({ id: newId("aud"), organisationId: viewer.organisationId, actorId: viewer.id, action: "brain.space_switch", subjectKind: "space", subjectId: spaceId, detail: { capability, to: on, was: was ?? null } });
    return true;
  });
}
