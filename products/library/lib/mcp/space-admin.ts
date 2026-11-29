/**
 * A space's settings and people over MCP (product owner: everything a screen does, a tool does). The
 * space's settings tabs (People, Access, How it works, Look) and what the sidebar does with spaces, each tool running
 * the function its form runs (lib/spaces/write.ts, lib/spaces/access-request.ts, lib/mirror/config.ts,
 * lib/suite/settings.ts, lib/search/hybrid-settings.ts, lib/rooms/rooms.ts, lib/spaces/pins.ts, lib/spaces/types.ts,
 * lib/templates/starting.ts, lib/settings/space-type-order.ts), as the caller and with their own right, audited as the
 * form is.
 *
 * - `read_space_settings`: what the tabs show, to whoever may read the space.
 * - `set_space_settings`: the tabs' switches and fields in one call, only what is sent changing.
 * - `set_space_member` and `answer_access_request`: People; `request_space_access`: "Ask to edit".
 * - `set_space_mirror`: a mirrored space's git (a manager of Library who manages the space).
 * - `pin_space`: a person's sidebar. `delete_space_type`, `fill_spaces_of_type` and `order_space_types`: Settings,
 *   Space types (a manager of Library).
 *
 * Three switches stay a person's, on screen, and are only read here: "AI edits save at once", whether Ask reads the
 * space and whether search reads it by meaning each decide what AI may do or read, and a setting like that is never
 * one an AI sets (set_space_collaboration's rule, question 4).
 */
import { eq } from "drizzle-orm";
import { actionError } from "@codefox/shared/http/action.ts";
import { isSpaceRight, type SpaceRight } from "@codefox/shared/access";
import { getDb } from "@/lib/db/client";
import { spaces } from "@/lib/db/schema";
import { spaceQuota } from "@/lib/files/quota";
import { mirrorView, rotateWebhookSecret, setMirror } from "@/lib/mirror/config";
import { roomsMayShow, setRoomsMayShow } from "@/lib/rooms/rooms";
import { spaceHybrid } from "@/lib/search/hybrid-settings";
import { answerAccessRequest, askForSpaceAccess, pendingAccessRequests } from "@/lib/spaces/access-request";
import { COLLABORATION_DEFAULTS, spaceCollaboration } from "@/lib/spaces/collaboration";
import { pinSpaces } from "@/lib/spaces/pins";
import { agentsIn, deleteSpaceType, listSpaceTypes } from "@/lib/spaces/types";
import { moveSpacesAndDeleteType } from "@/lib/spaces/type-delete";
import { addMemberByEmail, changeSpaceSlug, GRAPH_COLOURS, listMembers, renameSpace, setGraphColour, setMemberRight, setSpaceVisibility } from "@/lib/spaces/write";
import { outsideSharingAllowed } from "@/lib/shares/write";
import { askReads } from "@/lib/suite/settings";
import { fillSpacesOfType } from "@/lib/templates/starting";
import { reorderSpaceTypes } from "@/lib/settings/space-type-order";
import type { McpCtx } from "./auth";
import { ADMIN_ONLY, appUrl, findSpace, iso, json, NOT_FOUND_SPACE, refuse, str, viewerOf, type Tool } from "./answer";
import { CHANGE, DESTROY, firstWrong, keyedTool, PERSON_ONLY, personalSpaceOf, READ, spaceWhere, want } from "./kit";

const SPACE_ARG = { type: "string", description: "The space's id or slug (list_spaces)." } as const;

const readSpaceSettingsTool: Tool = {
  def: {
    name: "read_space_settings",
    title: "Read a space's settings",
    description:
      "What a space's settings tabs show, to anyone who can read the space: People (members, each with their right, and, for its managers, the requests to edit that wait), Access (who can open it, who comments and suggests, outside sharing, whether rooms may show its pages), " +
      "How it works (its kind, what AI may do there, whether Ask and search by meaning read it, its upload quota, and a mirrored space's git), and Look (its name, address, look and graph colour). Changes nothing.",
    inputSchema: { type: "object", properties: { space: SPACE_ARG }, required: ["space"], additionalProperties: false },
    annotations: READ,
  },
  handler: async (ctx, args) => {
    const space = await findSpace(ctx, str(args.space));
    if (!space) return NOT_FOUND_SPACE();
    const db = getDb();
    const viewer = viewerOf(ctx);
    const manages = space.right === "manage";
    const [members, requests, collaboration, outside, rooms, ask, hybrid, quota, [row]] = await Promise.all([
      listMembers(db, viewer, space.id),
      manages ? pendingAccessRequests(db, viewer, { spaceId: space.id }) : Promise.resolve([]),
      spaceCollaboration(db, space.id),
      outsideSharingAllowed(db, space.id),
      roomsMayShow(db, ctx.user.organisationId, space.id),
      askReads(db, space.id),
      spaceHybrid(db, space.id),
      spaceQuota(db, space.id),
      db.select({ graphColour: spaces.graphColour }).from(spaces).where(eq(spaces.id, space.id)),
    ]);
    const mirror = space.kind === "mirrored" ? await mirrorView(db, viewer, space) : null;
    return json({
      space: { id: space.id, slug: space.slug, name: space.name, url: appUrl(`/s/${space.slug}`), type: space.type?.key ?? null, your_right: space.right, archived: !!space.archivedAt },
      people: {
        members: (members ?? []).map((m) => ({ user_id: m.id, name: m.name, email: m.email, right: m.right, agent: m.agent, status: m.status })),
        requests_to_edit: requests.map((r) => ({ user_id: r.person.id, name: r.person.name, email: r.person.email, asked_at: iso(r.at) })),
      },
      access: {
        visibility: space.visibility,
        ...(collaboration ?? COLLABORATION_DEFAULTS),
        allow_outside_sharing: outside,
        rooms_may_show: rooms,
      },
      behaviour: {
        ai: space.type ? agentsIn(space) : "suggest",
        ai_writes_directly: space.aiWritesDirectly,
        ask_reads: ask ?? true,
        hybrid_search: hybrid ?? true,
        quota: { used_bytes: quota.used, quota_bytes: quota.quota, own_mb: quota.ownMb },
        mirror: mirror
          ? {
              repository: mirror.repository,
              branch: mirror.branch,
              paths: mirror.paths,
              has_credential: mirror.hasCredential,
              last_commit: mirror.lastCommit,
              last_run_at: mirror.lastRunAt ? iso(mirror.lastRunAt) : null,
              last_error: mirror.lastError,
              readers_chosen: mirror.readersChosen ? { by: mirror.readersChosen.by, at: iso(mirror.readersChosen.at) } : null,
              // What GitHub is given: its address, never its secret, which a person copies from the space's settings.
              ...(mirror.webhook ? { webhook: { url: mirror.webhook.url, secret: "Copy it from How it works in the space's settings: a secret never enters a tool's answer." } } : {}),
            }
          : null,
      },
      look: { name: space.name, slug: space.slug, look: space.look, graph_colour: row?.graphColour ?? null },
    });
  },
};

const VISIBILITY_WORDS = 'visibility is who can open it: "members" (only its members), "organisation" (everyone here), as Access offers.';

const setSpaceSettingsTool = keyedTool({
  name: "set_space_settings",
  title: "Change a space's settings",
  description:
    "For a space's managers, as its settings tabs: only what you send changes. name renames it (its address stays); slug changes its address (the old one still opens it); visibility is who can open it; " +
    "graph_colour its colour on the graph (0 to 3, or null for its kind's); rooms_may_show whether rooms may show its pages. " +
    'What decides what AI may do or read there ("AI edits save at once", whether Ask reads it, whether search reads it by meaning) is a person\'s, on screen, and is only read here (read_space_settings). ' +
    "mirror_readers_chosen confirms, for a mirrored space, that its readers may read what it mirrors. Answers what was changed; read_space_settings reads them all.",
  properties: {
    space: SPACE_ARG,
    name: { type: "string", description: "Its new name." },
    slug: { type: "string", description: "Its new address, in words; a short random tail is added." },
    visibility: { type: "string", description: VISIBILITY_WORDS },
    mirror_readers_chosen: { type: "boolean", description: "For a mirrored space whose readers change: you choose that they read what it mirrors." },
    graph_colour: { type: ["number", "null"], description: "0 to 3, or null for its kind's colour." },
    rooms_may_show: { type: "boolean", description: "Whether rooms may show its pages." },
  },
  required: ["space"],
  annotations: CHANGE,
  check: (a) =>
    firstWrong(
      want.str(a, "space", true),
      want.str(a, "name"),
      want.str(a, "slug"),
      want.str(a, "visibility"),
      want.bool(a, "mirror_readers_chosen"),
      a.graph_colour === null || a.graph_colour === undefined || (GRAPH_COLOURS as readonly unknown[]).includes(a.graph_colour) ? null : "graph_colour is 0, 1, 2, 3 or null.",
      want.bool(a, "rooms_may_show"),
    ) ?? (["name", "slug", "visibility", "graph_colour", "rooms_may_show"].some((k) => a[k] !== undefined) ? null : "Send what changes: name, slug, visibility, graph_colour or rooms_may_show."),
  where: (ctx, a) => spaceWhere(ctx, a.space),
  run: async (ctx, a) => {
    const db = getDb();
    const viewer = viewerOf(ctx);
    const space = (await findSpace(ctx, str(a.space)))!;
    const opts = { mirrorReadersChosen: a.mirror_readers_chosen === true };
    const changed: string[] = [];
    if (typeof a.name === "string") changed.push(`name: ${(await renameSpace(db, viewer, space.id, a.name)).name}`);
    if (typeof a.visibility === "string") {
      await setSpaceVisibility(db, viewer, space.id, a.visibility, opts);
      changed.push("visibility");
    }
    if (a.graph_colour !== undefined) {
      await setGraphColour(db, viewer, space.id, a.graph_colour as number | null);
      changed.push("graph_colour");
    }
    if (typeof a.rooms_may_show === "boolean") {
      await setRoomsMayShow(db, viewer, space.id, a.rooms_may_show);
      changed.push("rooms_may_show");
    }
    let slug = space.slug;
    if (typeof a.slug === "string") {
      const done = await changeSpaceSlug(db, viewer, space.id, a.slug);
      slug = done.slug;
      if (done.changed) changed.push("slug");
    }
    return { space: { id: space.id, slug, url: appUrl(`/s/${slug}`) }, changed, message: changed.length ? "Saved." : "Nothing changed." };
  },
  fallback: "Could not change the space's settings.",
});

const setSpaceMemberTool = keyedTool({
  name: "set_space_member",
  title: "Add a member to a space, change their right, or remove them",
  description:
    'For a space\'s managers, as its People tab: add someone already in the organisation by email, or change a member\'s right by user_id, to "read", "edit" or "manage"; right "remove" takes them out of the space. ' +
    "Never a personal space; the last person managing a space stays. mirror_readers_chosen confirms, for a mirrored space, that a new reader may read what it mirrors. read_space_settings lists the members.",
  properties: {
    space: SPACE_ARG,
    email: { type: "string", description: "A person in the organisation, to add (or change) by their address." },
    user_id: { type: "string", description: "Or a member, by their id (read_space_settings)." },
    right: { type: "string", enum: ["read", "edit", "manage", "remove"], description: "What they may do there, or remove." },
    mirror_readers_chosen: { type: "boolean", description: "For a mirrored space: you choose that they read what it mirrors." },
  },
  required: ["space", "right"],
  annotations: CHANGE,
  check: (a) =>
    firstWrong(want.str(a, "space", true), want.str(a, "email"), want.str(a, "user_id"), want.oneOf(a, "right", ["read", "edit", "manage", "remove"], true), want.bool(a, "mirror_readers_chosen")) ??
    (!a.email === !a.user_id ? "Send email or user_id: who to add or change." : a.email && a.right === "remove" ? "Remove a member by user_id." : null),
  where: (ctx, a) => spaceWhere(ctx, a.space),
  run: async (ctx, a) => {
    const db = getDb();
    const viewer = viewerOf(ctx);
    const space = (await findSpace(ctx, str(a.space)))!;
    const opts = { mirrorReadersChosen: a.mirror_readers_chosen === true };
    if (typeof a.email === "string") {
      await addMemberByEmail(db, viewer, space.id, a.email, a.right as string, opts);
      return { space: space.slug, email: a.email, right: a.right, message: "Added." };
    }
    const next = a.right === "remove" ? null : (a.right as string);
    if (next !== null && !isSpaceRight(next)) return refuse("invalid-argument", "right is read, edit, manage or remove.");
    await setMemberRight(db, viewer, space.id, str(a.user_id), next as SpaceRight | null, opts);
    return { space: space.slug, user_id: str(a.user_id), right: a.right, message: next === null ? "Removed from the space." : "Saved." };
  },
  fallback: "Could not change their access.",
});

const askForSpaceAccessTool = keyedTool({
  name: "request_space_access",
  title: "Ask to edit a space",
  description: "As \"Ask to edit\" on a space you read but cannot edit: its managers are told in their inbox, once a day at most. Answers whether they were told now. A person's: an agent identity asks the person it works for.",
  properties: { space: SPACE_ARG },
  required: ["space"],
  annotations: CHANGE,
  check: (a) => want.str(a, "space", true),
  where: (ctx, a) => (ctx.user.kind === "agent" ? Promise.resolve(PERSON_ONLY("Asking to edit a space")) : spaceWhere(ctx, a.space)),
  run: async (ctx, a) => {
    const space = (await findSpace(ctx, str(a.space)))!;
    const { told } = await askForSpaceAccess(getDb(), { ...viewerOf(ctx), name: ctx.user.name }, space.id);
    return { space: space.slug, told, message: told ? "Asked. The people managing this space will see it in their inbox." : "You asked today already. The people managing this space have it in their inbox." };
  },
  fallback: "Could not ask for access.",
});

const answerAccessRequestTool = keyedTool({
  name: "answer_access_request",
  title: "Answer a request to edit a space",
  description: 'For a space\'s managers, as Waiting for you and its People tab: give the person who asked the edit right ("give"), or turn the request down ("decline": they can still read it). read_space_settings lists the requests that wait.',
  properties: { space: SPACE_ARG, user_id: { type: "string", description: "The person who asked." }, answer: { type: "string", enum: ["give", "decline"], description: "give the edit right, or decline." } },
  required: ["space", "user_id", "answer"],
  annotations: CHANGE,
  check: (a) => firstWrong(want.str(a, "space", true), want.str(a, "user_id", true), want.oneOf(a, "answer", ["give", "decline"], true)),
  where: (ctx, a) => spaceWhere(ctx, a.space),
  run: async (ctx, a) => {
    const space = (await findSpace(ctx, str(a.space)))!;
    const { name, space: spaceName } = await answerAccessRequest(getDb(), viewerOf(ctx), space.id, str(a.user_id), a.answer as "give" | "decline");
    return { space: space.slug, user_id: str(a.user_id), answer: a.answer, message: a.answer === "give" ? `${name} can edit ${spaceName} now.` : `Turned down. ${name} can still read ${spaceName}.` };
  },
  fallback: "Could not answer the request.",
});

const setSpaceMirrorTool = keyedTool({
  name: "set_space_mirror",
  title: "Set what a mirrored space follows in git",
  description:
    "For a manager of Library who manages a mirrored space (§5.7), as How it works: the repository, branch and paths (one glob each) it copies from, remove_credential to take a private repository's token off (a token is set by a person on screen: a credential never enters a tool), " +
    "and readers_chosen, your explicit choice that the space's readers read those files whoever reads the repository. rotate_webhook_secret true makes a new webhook secret instead: GitHub's deliveries signed with the old one are refused until a person copies the new one from the space's settings into GitHub.",
  properties: {
    space: SPACE_ARG,
    repository: { type: "string", description: "The repository, such as https://github.com/acme/handbook." },
    branch: { type: "string", description: "The branch it follows." },
    paths: { type: "array", items: { type: "string" }, description: "The files it copies, one glob each, such as docs/**/*.md." },
    remove_credential: { type: "boolean", description: "true takes the credential off." },
    readers_chosen: { type: "boolean", description: "Your choice that the space's readers read these files." },
    rotate_webhook_secret: { type: "boolean", description: "true makes a new webhook secret, and changes nothing else." },
  },
  required: ["space"],
  annotations: CHANGE,
  check: (a) =>
    firstWrong(want.str(a, "space", true), want.str(a, "repository"), want.str(a, "branch"), want.strs(a, "paths"), want.bool(a, "remove_credential"), want.bool(a, "readers_chosen"), want.bool(a, "rotate_webhook_secret")) ??
    (a.rotate_webhook_secret === true ? null : typeof a.repository !== "string" || typeof a.branch !== "string" || !Array.isArray(a.paths) ? "Send repository, branch and paths (or rotate_webhook_secret true)." : null),
  where: (ctx, a) => spaceWhere(ctx, a.space),
  run: async (ctx, a) => {
    const viewer = viewerOf(ctx);
    const space = (await findSpace(ctx, str(a.space)))!;
    if (a.rotate_webhook_secret === true) {
      await rotateWebhookSecret(getDb(), viewer, space.id);
      return { space: space.slug, message: "A new secret is set. A person copies it from How it works in the space's settings into the webhook's settings in GitHub: deliveries signed with the old one are refused until then." };
    }
    await setMirror(getDb(), viewer, space.id, {
      repository: a.repository as string,
      branch: a.branch as string,
      paths: a.paths as string[],
      credential: null,
      removeCredential: a.remove_credential === true,
      readersChosen: a.readers_chosen === true,
    });
    return { space: space.slug, message: "Saved. It copies from git in a moment." };
  },
  fallback: "Could not save what it follows in git.",
});

const pinSpaceTool = keyedTool({
  name: "pin_space",
  title: "Pin spaces to your sidebar, or unpin them",
  description: "As a space's pin: pin spaces to your own sidebar (pinned true), where a kind of space that shows only some of its spaces shows its pins first, or unpin them. One space or several. Yours alone.",
  properties: { spaces: { type: "array", items: { type: "string" }, description: "The spaces' ids or slugs (list_spaces)." }, pinned: { type: "boolean", description: "true pins them; false unpins them." } },
  required: ["spaces", "pinned"],
  annotations: CHANGE,
  check: (a) => firstWrong(want.strs(a, "spaces", true), want.bool(a, "pinned", true)) ?? ((a.spaces as string[]).length ? null : "Name at least one space."),
  run: async (ctx, a) => {
    const ids: string[] = [];
    for (const ref of a.spaces as string[]) {
      const space = await findSpace(ctx, ref);
      if (!space) return NOT_FOUND_SPACE();
      ids.push(space.id);
    }
    const outcome = await pinSpaces(getDb(), viewerOf(ctx), ids, a.pinned as boolean);
    return { pinned: a.pinned as boolean, done: outcome.done, refused: outcome.failed.map((f) => ({ space: f.id, message: actionError(f.reason, "Could not change the pin.").error })) };
  },
  fallback: "Could not change the pins.",
});

const deleteSpaceTypeTool = keyedTool({
  name: "delete_space_type",
  title: "Delete a space type",
  description:
    "For a manager, as Settings, Space types: delete one of the organisation's space types. A type that holds no space goes at once; one that holds spaces goes only with move_to, the type each of its spaces moves to first (a link the new type cannot hold ends). confirm repeats its key.",
  properties: {
    key: { type: "string", description: "The type's key (list_space_types)." },
    move_to: { type: "string", description: "The type its spaces move to, when it holds any." },
    confirm: { type: "string", description: "The type's key again, to confirm." },
  },
  required: ["key", "confirm"],
  annotations: DESTROY,
  check: (a) => firstWrong(want.str(a, "key", true), want.str(a, "move_to")) ?? (a.confirm !== a.key ? "confirm repeats key, to say you mean to delete the type." : null),
  where: async (ctx) => (ctx.user.role !== "admin" ? ADMIN_ONLY("Only a manager deletes space types.") : personalSpaceOf(ctx)),
  run: async (ctx, a) => {
    const viewer = viewerOf(ctx);
    if (typeof a.move_to === "string" && a.move_to) {
      const moved = await moveSpacesAndDeleteType(getDb(), viewer, str(a.key), a.move_to);
      return { key: str(a.key), deleted: true, spaces_moved: moved.moved, links_ended: moved.unlinked, message: `Deleted, after moving ${moved.moved} ${moved.moved === 1 ? "space" : "spaces"} to ${a.move_to}.` };
    }
    await deleteSpaceType(getDb(), viewer, str(a.key));
    return { key: str(a.key), deleted: true, spaces_moved: 0, links_ended: 0, message: "Deleted." };
  },
  fallback: "Could not delete the space type.",
});

const fillSpacesOfTypeTool = keyedTool({
  name: "fill_spaces_of_type",
  title: "Add a type's starting pages to its spaces",
  description:
    "For a manager, as Settings, Space types: add to each space of a type you may edit what the type's starting template has and the space lacks (by key), moving and renaming nothing. Spaces you cannot edit are counted, never named.",
  properties: { key: { type: "string", description: "The type's key (list_space_types)." } },
  required: ["key"],
  annotations: CHANGE,
  check: (a) => want.str(a, "key", true),
  where: async (ctx) => (ctx.user.role !== "admin" ? ADMIN_ONLY("Only a manager adds a type's starting pages to its spaces.") : personalSpaceOf(ctx)),
  run: async (ctx, a) => {
    const done = await fillSpacesOfType(getDb(), viewerOf(ctx), str(a.key));
    if (!done.template) return { key: str(a.key), template: null, filled: [], skipped: done.skipped, message: "This type starts its spaces from no template, so there is nothing to add." };
    return {
      key: str(a.key),
      template: done.template,
      filled: done.filled.map((f) => ({ space: { id: f.id, slug: f.slug, name: f.name }, pages_made: f.made.length, kept: f.kept, ...(f.refused ? { refused: f.refused } : {}) })),
      skipped: done.skipped,
    };
  },
  fallback: "Could not add the starting template's pages.",
});

const orderSpaceTypesTool = keyedTool({
  name: "order_space_types",
  title: "Put the space types in a new order",
  description: "For a manager, as Settings, Space types: the organisation's space types in the order the sidebar shows them, every key in its new place (list_space_types gives them).",
  properties: { keys: { type: "array", items: { type: "string" }, description: "Every type's key, in the new order." } },
  required: ["keys"],
  annotations: CHANGE,
  check: (a) => want.strs(a, "keys", true),
  where: async (ctx) => (ctx.user.role !== "admin" ? ADMIN_ONLY("Only a manager orders the space types.") : personalSpaceOf(ctx)),
  run: async (ctx, a) => {
    const moved = await reorderSpaceTypes(getDb(), viewerOf(ctx), a.keys as string[]);
    const types = await listSpaceTypes(getDb(), ctx.user.organisationId);
    return { order: types.map((t) => t.key), moved, message: moved ? "Saved. The sidebar follows the new order." : "Nothing changed." };
  },
  fallback: "Could not save the order.",
});

export const spaceAdminTools: Tool[] = [
  readSpaceSettingsTool,
  setSpaceSettingsTool,
  setSpaceMemberTool,
  askForSpaceAccessTool,
  answerAccessRequestTool,
  setSpaceMirrorTool,
  pinSpaceTool,
  deleteSpaceTypeTool,
  fillSpacesOfTypeTool,
  orderSpaceTypesTool,
];
