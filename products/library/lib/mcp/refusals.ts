import { and, asc, eq, isNull } from "drizzle-orm";
import type { McpToolResult, McpToolset } from "@codefox/shared/mcp/server.ts";
import { structuredResult } from "@codefox/shared/mcp/tool-kit.ts";
import { getDb } from "@/lib/db/client";
import { spaceMembers, users } from "@/lib/db/schema";
import { getPage } from "@/lib/pages/queries";
import { getSpace, type Viewer } from "@/lib/spaces/access";
import type { McpCtx } from "./auth";

/**
 * Refusals that say what to do (build phase release 2, item 6; the research's rule: an error an agent can act on).
 * Every refusal a Library tool answers has one shape:
 *
 *   { error, message, fix, who: { role, people? }, ...what it needs to try again }
 *
 * - `error` is the refusal's fixed reason, as it always was (the contract holds: no code changes).
 * - `fix` is what would get past it, in one or two sentences an agent can act on.
 * - `who` is who can do that: `you` (the caller, by changing the call), `space-managers` (the people managing the
 *   space, by name), `admins` (the organisation's admins, by name), `a-person` (a person, not an agent: the space's
 *   managers are named as people who can), `your-owner` (the person who answers for this agent, in Admin) or
 *   `operator` (whoever runs this install: a setting of theirs).
 * - `message` says why, then the fix, then who, so a client that shows only the text still reads all three.
 *
 * Names are looked up when the refusal is answered (`withRefusalHelp`), only for a space the caller can read: a space
 * they cannot read is answered as one that does not exist, so its managers are never named (§7.5). People are named
 * with their address, so an agent can mention them in a comment. Each reason's default is `REFUSALS` below; a call site
 * that knows better passes its own (`refuse`'s `help`).
 */

export type HelpRole = "you" | "space-managers" | "admins" | "a-person" | "your-owner" | "operator";
export const HELP_ROLES: readonly HelpRole[] = ["you", "space-managers", "admins", "a-person", "your-owner", "operator"];

export interface Help {
  /** What would fix it; null where the refusal's own message already is the fix (it says what to send). */
  fix: string | null;
  who: HelpRole;
}

const you = (fix: string | null = null): Help => ({ fix, who: "you" });

/**
 * Every reason a Library tool refuses with, and its default fix and who. A reason missing here does not compile
 * (`RefusalCode`), and lib/mcp/refusals.int.test.ts walks the tool list's refusals for the shape.
 */
export const REFUSALS = {
  "invalid-argument": you(),
  "invalid-idempotency-key": you(),
  "idempotency-key-reused": you(),
  "not-found": you(
    "Check the id or slug: list_spaces, list_pages and search give the ones you can open (describe_library sums them up). A page or space you cannot open is answered as one that does not exist.",
  ),
  "stale-base": you("Read the page again (its current_version is given here) and send your change against that version."),
  "no-such-version": you("page_history lists the page's versions: name one of those."),
  "unknown-session": you("Call start_ai_session for a session_id of your own, or leave session_id out to join this connection's current session."),
  "invalid-source": you("Name in made_from only versions you can read: page_history lists a page's versions, and a page you cannot open, or a purged or flagged version, cannot be one. Leave that source out, or save it first."),
  "not-a-doc": you("This page holds a file or an artifact: read it with read_page, and save it as one (file_name, or html), or choose a doc."),
  "not-an-artifact": you(),
  "not-the-same-kind": you(),
  "not-linked": you(),
  "name-taken": you(),
  "key-taken": you(),
  "key-mismatch": you(),
  "too-large": you(),
  "invalid-artifact": you(),
  "unsupported-type": you(),
  "not-a-file": you("This page is a doc or an artifact: save its text as markdown, or its html."),
  "no-change": you(),
  "no-text": you(),
  empty: you(),
  closed: you(),
  revised: you("Read it again, then send your change against what it says now."),
  "ambiguous-quote": you("Quote more of the passage, so it occurs exactly once on the page."),
  "bad-anchor": you(),
  resolved: you(),
  "too-long": you(),
  "too-many-mentions": you(),
  "quote-not-found": you(),
  // Release 3: edit_page's misses (and read_page's section mode), each message saying what to send instead.
  "no-match": you(),
  "several-matches": you(),
  "no-section": you(),
  "several-sections": you(),
  // Release 3: a changes cursor this install did not give, or from before a restore; the answer carries a fresh one.
  "invalid-cursor": you("Start again from now with the cursor in this answer."),
  // Release 3: move_page's and merge_pages' own refusals, each message saying what to do first.
  "in-trash": you(),
  "same-space": you("Leave space out to move it within its space (parent_id)."),
  open: you("Try again once nobody has the page open; a clash between live edits is resolved by a person in the editor first."),
  busy: you("Send the same call again: it is retryable."),
  "other-space": you(),
  inside: you(),
  "too-many-threads": { fix: "A person resolves some of the page's open threads; then comment again, or reply in a thread that is open.", who: "a-person" },
  "hash-mismatch": you("Send the file's bytes again, whole, as they are."),
  "not-an-image": you("Send an image (PNG, JPEG, GIF or WebP)."),
  "not-offered": you("Copy a template this space offers: list_pages' template, or search with template true, in this space."),
  "not-a-template": you("Name one of the organisation's templates: describe_library's templates with scope organisation (a manager makes a page one from its More actions menu)."),
  purged: you("Its bytes are gone for good: read or copy another version (page_history lists them)."),
  /** A setting refused for a reason its message gives (`actionError`): read as it says. */
  refused: you(),
  forbidden: { fix: "Ask one of the space's managers to give you the right in its settings (Members), or work in a space where you have it.", who: "space-managers" },
  "proposals-only": {
    fix: 'Save it in your own personal space or a space you made with create_space; or ask a manager of this space to switch on "AI edits save at once" in its settings, or a manager to let AI write in its type (Settings, Space types).',
    who: "space-managers",
  },
  "over-quota": { fix: "Trash pages or files you no longer need, or ask a manager to raise the space's upload quota (set_space_quota).", who: "admins" },
  mirrored: { fix: "Change it in git, where the message says it lives: Library follows the repository.", who: "a-person" },
  clash: { fix: "A person resolves the clash in the editor; then send the same write again (it is retryable).", who: "a-person" },
  "not-yet-scanned": you("Try again in a minute or so: Vulpes reads a file's text in the background, and an agent may read it once the scan finds nothing shaped like a credential."),
  "not-scanned": { fix: "A manager of the organisation releases it on the file's page after looking at it; until then a person can read it on their own connection.", who: "admins" },
  "credential-flagged": { fix: "Ask a person to read it on their own connection, or to take the credential-shaped value out of the page (and rotate the credential).", who: "a-person" },
  flagged: { fix: "Ask a person to read it on their own connection, or to take the credential-shaped value out of the page (and rotate the credential).", who: "a-person" },
  "too-many": { fix: "Wait until a person reviews some of what is waiting here, then try again; or make a smaller copy.", who: "a-person" },
  "room-not-held": { fix: "Prepare a new room with prepare_room (space, not room). Where AI writes directly, change this one with the room's own tools (read_room says what it holds); elsewhere a person changes it on its page.", who: "a-person" },
} satisfies Record<string, Help>;

export type RefusalCode = keyof typeof REFUSALS;
export const REFUSAL_CODES = Object.keys(REFUSALS) as RefusalCode[];

/** Where a refusal is about, when the call's own arguments do not say it plainly (`page_id`, then `space`). */
export type RefusalPlace = { spaceId: string } | { pageId: string };

/** What `refuse` takes beyond its reason and message: its own fix and who, and the space it is about. */
export interface RefusalHelp {
  fix?: string | null;
  who?: HelpRole;
  at?: RefusalPlace;
}

/** Where each refusal is about, for `withRefusalHelp` to name its people; kept beside the result, never sent. */
const placeOf = new WeakMap<McpToolResult, RefusalPlace>();

/** The words of a message and its fix, the fix left out where the message already says it. */
function withFix(message: string, fix: string | null): string {
  if (!fix || message.includes(fix)) return message;
  return `${message.trim()} ${fix}`;
}

/** A refusal in the one shape: its reason, why (the message), what would fix it and who can (people named later). */
export function refusal(error: RefusalCode, message: string, extra: Record<string, unknown> = {}, help: RefusalHelp = {}): McpToolResult {
  const preset: Help = REFUSALS[error];
  const fix = help.fix === undefined ? preset.fix : help.fix;
  const who = help.who ?? preset.who;
  const result = structuredResult({ error, message: withFix(message, fix), fix: fix ?? message, who: { role: who }, ...extra }, { isError: true });
  if (help.at) placeOf.set(result, help.at);
  return result;
}

/** At most this many people are named in a refusal; the space's settings list the rest. */
export const MAX_NAMED = 5;

export interface NamedPerson {
  name: string;
  email: string;
}

/** The people (never an agent) managing the space, active, by name. */
export async function spaceManagersOf(spaceId: string): Promise<NamedPerson[]> {
  return getDb()
    .select({ name: users.name, email: users.email })
    .from(spaceMembers)
    .innerJoin(users, and(eq(users.organisationId, spaceMembers.organisationId), eq(users.id, spaceMembers.userId)))
    .where(and(eq(spaceMembers.spaceId, spaceId), eq(spaceMembers.spaceRight, "manage"), eq(users.kind, "person"), isNull(users.deactivatedAt)))
    .orderBy(asc(users.name))
    .limit(MAX_NAMED);
}

/** The organisation's admins, active people, by name. */
export async function adminsOf(organisationId: string): Promise<NamedPerson[]> {
  return getDb()
    .select({ name: users.name, email: users.email })
    .from(users)
    .where(and(eq(users.organisationId, organisationId), eq(users.role, "admin"), eq(users.kind, "person"), isNull(users.deactivatedAt)))
    .orderBy(asc(users.name))
    .limit(MAX_NAMED);
}

const named = (people: NamedPerson[]) => {
  const each = people.map((p) => `${p.name} (${p.email})`);
  return each.length <= 1 ? each.join("") : `${each.slice(0, -1).join(", ")} or ${each.at(-1)}`;
};

/** The sentence that says who can, from the role and the people found. */
function whoWords(role: HelpRole, people: NamedPerson[], spaceKnown: boolean): string | null {
  switch (role) {
    case "you":
      return null;
    case "space-managers":
      if (people.length) return `Who can: ${named(people)}, who ${people.length === 1 ? "manages" : "manage"} the space.`;
      return spaceKnown ? "Who can: the space's managers, and nobody manages it just now: a manager can add someone to manage it." : "Who can: the space's managers (its settings list them).";
    case "admins":
      return people.length ? `Who can: a manager, ${named(people)}.` : "Who can: a manager of this organisation.";
    case "a-person":
      return people.length ? `Who can: a person, not an agent, such as ${named(people)}, who ${people.length === 1 ? "manages" : "manage"} the space.` : "Who can: a person, not an agent.";
    case "your-owner":
      return "Who can: the person who answers for this agent, or a manager, in Admin.";
    case "operator":
      return "Who can: whoever runs this install, in its settings.";
  }
}

/** The space a refusal is about, among those the caller reads; null when it names none, or none they read. */
async function spaceOf(ctx: McpCtx, args: Record<string, unknown>, at: RefusalPlace | undefined): Promise<string | null> {
  const viewer: Viewer = { id: ctx.user.id, organisationId: ctx.user.organisationId, role: ctx.user.role, kind: ctx.user.kind };
  const db = getDb();
  const pageId = at && "pageId" in at ? at.pageId : !at && typeof args.page_id === "string" ? args.page_id : null;
  if (pageId) return (await getPage(db, viewer, pageId))?.spaceId ?? null;
  const ref = at && "spaceId" in at ? at.spaceId : typeof args.space === "string" ? args.space.trim() : "";
  if (!ref) return null;
  return ((await getSpace(db, viewer, { id: ref })) ?? (await getSpace(db, viewer, { slug: ref })))?.id ?? null;
}

/** A refusal with its people named and the who sentence in its message; anything else is passed through as it is. */
export async function nameWhoCan(ctx: McpCtx, args: Record<string, unknown>, result: McpToolResult): Promise<McpToolResult> {
  if (!result.isError) return result;
  const data = (result.structuredContent ?? {}) as Record<string, unknown>;
  const role = (data.who as { role?: HelpRole } | undefined)?.role;
  if (typeof data.error !== "string" || !role || !HELP_ROLES.includes(role)) return result;
  let people: NamedPerson[] = [];
  let spaceKnown = false;
  if (role === "space-managers" || role === "a-person") {
    const spaceId = await spaceOf(ctx, args, placeOf.get(result));
    spaceKnown = !!spaceId;
    if (spaceId) people = await spaceManagersOf(spaceId);
  } else if (role === "admins") {
    people = await adminsOf(ctx.user.organisationId);
  }
  const words = whoWords(role, people, spaceKnown);
  const message = words && typeof data.message === "string" && !data.message.includes("Who can:") ? `${data.message} ${words}` : data.message;
  return structuredResult({ ...data, message, who: { role, ...(role === "you" || role === "your-owner" || role === "operator" ? {} : { people }) } }, { isError: true });
}

/** The toolset with every handler's refusal named (`nameWhoCan`): what /api/mcp serves. */
export function withRefusalHelp(tools: McpToolset<McpCtx>): McpToolset<McpCtx> {
  return tools.map((tool) => ({ ...tool, handler: async (ctx, args) => nameWhoCan(ctx, args, await tool.handler(ctx, args)) }));
}
