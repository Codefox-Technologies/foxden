/**
 * The rest of a room's page over MCP (product owner: everything a screen does, a tool does): making a
 * room, its people and their links, its link, answering its visitors, its alerts, its settings and look as read, the
 * page picker, the documents it references from Fennec and Corsac, the brain's follow-up drafts, its front page
 * designed or copied, and its gate's steps and decisions. Each runs the function the room's page runs (lib/rooms/*,
 * lib/brain/followup/outcome.ts, lib/integrations/corsac/*), as the caller, with their own right on the room, and is
 * audited as the page's action is.
 *
 * They follow ./room-publish.ts's rule, as every room tool does: an MCP caller changes a room only in a space whose type
 * lets AI write directly (`roomToChange`), and is refused, with nothing changed, anywhere else; there a person does it
 * on the room's page. Reading asks only that the caller may see the room (and, for what only its managers see, that
 * they manage it). Whatever reaches someone outside (an invitation, a link, an answer, a let-in) is open-world.
 */
import { and, eq } from "drizzle-orm";
import { fileToolResult } from "@codefox/shared/mcp/file-result.ts";
import { getDb } from "@/lib/db/client";
import { brainFollowups } from "@/lib/db/schema";
import { discardFollowup, markFollowupSent, sendFollowupAnswer } from "@/lib/brain/followup/outcome";
import { connection, CorsacError } from "@/lib/integrations/corsac/client";
import { sendNewDocuments } from "@/lib/integrations/corsac/documents";
import { sharedTemplates, templateDetail } from "@/lib/integrations/corsac/templates";
import { readRoomDeal } from "@/lib/integrations/fennec/rooms";
import { cleanTitle } from "@/lib/rooms/items";
import { createRoomFor } from "@/lib/rooms/create-for";
import { designFrontPage, discardFrontDraft, frontFromLayout, frontLayouts, makeFrontPage, useFrontDraft, type FrontMade } from "@/lib/rooms/front-design";
import { addStep, decideApproval, moveStep, publishTerms, removeStep, updateStep, waitingAsks } from "@/lib/rooms/gate/manage";
import { STEPS } from "@/lib/rooms/gate/steps";
import { inviteMany, listInvitees, newInviteeLink, removeUnopenedJoiners, revokeInvitee, sendInvitations } from "@/lib/rooms/invitees";
import { lookLogo } from "@/lib/rooms/look";
import { askRoomsMayShow, findPages, pickerSpaces } from "@/lib/rooms/picker";
import { addReference, findDocuments, REFERENCE_APPS } from "@/lib/rooms/references/add";
import { makeJoinLink, RoomRefusal, roomFor, setWelcomeNote, type RoomAccess } from "@/lib/rooms/rooms";
import { aiPublishesIn, PublishIsAPersons } from "@/lib/rooms/publish-prepared";
import { shareNewRoom } from "@/lib/rooms/simple";
import { ALERT_KINDS, setRoomAlerts } from "@/lib/rooms/visits/settings";
import { markAnswered, replyToQuestion } from "@/lib/rooms/visits/questions";
import { liveItems } from "@/lib/rooms/deliver";
import type { McpCtx } from "./auth";
import { actorOf, appUrl, findSpace, iso, json, NOT_FOUND_SPACE, pageUrl, refuse, str, viewerOf, type Tool } from "./answer";
import { CHANGE, DESTROY, firstWrong, keyedTool, OUTWARD, PERSON_ONLY, personalSpaceOf, READ, want } from "./kit";
import { NOT_FOUND_ROOM, ROOM_ARG, roomAnswer, roomToChange } from "./room-publish";

/** A door out that also stops what was there before (a new link): open-world, and not undoable. */
const OUTWARD_DESTROY = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true } as const;

/** The room's space, for the receipt, where the caller may change the room (`roomToChange`); else its refusal. */
const changeWhere = async (ctx: McpCtx, args: Record<string, unknown>) => {
  const found = await roomToChange(ctx, args, { content: true });
  return found.ok ? found.access.room.spaceId : found.refusal;
};

/**
 * `changeWhere` for what reaches the room's people (an invitation, a link, an answer, a let-in, a document to sign):
 * an agent identity never sends or invites by itself (lib/mcp/prepare-room.int.test.ts pins it; it prepares a room
 * and a person, or publish_room where AI writes directly, lets it out). A person's own connection does, as on screen.
 */
const outwardWhere = (what: string) => async (ctx: McpCtx, args: Record<string, unknown>) => (ctx.user.kind === "agent" ? PERSON_ONLY(what) : changeWhere(ctx, args));

/** The room the caller may see, for the receipt; a refusal when it is not one. */
const seeWhere = async (ctx: McpCtx, args: Record<string, unknown>) => {
  const access = await roomFor(getDb(), viewerOf(ctx), str(args.room));
  return access ? access.room.spaceId : NOT_FOUND_ROOM();
};

/** A room the caller manages, for a read only its managers make. */
async function managed(ctx: McpCtx, args: Record<string, unknown>): Promise<RoomAccess | ReturnType<typeof refuse>> {
  const access = await roomFor(getDb(), viewerOf(ctx), str(args.room));
  if (!access) return NOT_FOUND_ROOM();
  if (!access.manage) return refuse("forbidden", "Only the room's owner and the people managing its space see this.");
  return access;
}
const isAccess = (v: unknown): v is RoomAccess => typeof v === "object" && v !== null && "room" in v && "space" in v;

const ROOM_ONLY = { room: ROOM_ARG } as const;
const roomCheck = (a: Record<string, unknown>) => want.str(a, "room", true);
const after = async (ctx: McpCtx, roomId: string) => {
  const access = await roomFor(getDb(), viewerOf(ctx), roomId);
  return access ? roomAnswer(access.room) : null;
};

// ---- Making a room ----

const createRoomTool = keyedTool({
  name: "create_room",
  title: "Make a room",
  description:
    "Set up a room in draft, as the Rooms list's New room and Share documents do: nobody outside can open it until it is published. " +
    "Name the space its pages come from (space), or a Fennec deal it is for (fennec_deal_id), or the pages to start with (pages, from one or several spaces). kind is the room type (list_room_types; the usual one when left out); prepared_for whom it greets. " +
    "Only where AI writes directly in that space; elsewhere a person makes it. prepare_room makes a held room an agent fills in one call; share_space a room with a whole space in it.",
  properties: {
    name: { type: "string", description: "The room's name." },
    space: { type: "string", description: "The space its pages come from (id or slug)." },
    fennec_deal_id: { type: "string", description: "Or a Fennec deal it is for: its space and look are the deal's company's. Send space too to put it in another one, as when you cannot add to the company's." },
    pages: { type: "array", items: { type: "string" }, description: "Pages to put in it at once (up to 50), each at its latest named version." },
    kind: { type: "string", description: "The room type's key (list_room_types)." },
    prepared_for: { type: "string", description: "Whom it greets at the top; left out, whom its space decides." },
  },
  required: ["name"],
  annotations: CHANGE,
  check: (a) =>
    firstWrong(want.str(a, "name", true), want.str(a, "space"), want.str(a, "fennec_deal_id"), want.strs(a, "pages"), want.str(a, "kind"), want.str(a, "prepared_for")) ??
    (!a.space && !a.fennec_deal_id && !(Array.isArray(a.pages) && a.pages.length) ? "Send space, fennec_deal_id or pages: where the room's pages come from." : Array.isArray(a.pages) && a.pages.length > 50 ? "At most 50 pages at once; add more with add_room_items." : null),
  where: async (ctx, a) => {
    if (!a.space) return personalSpaceOf(ctx);
    const space = await findSpace(ctx, str(a.space));
    if (!space) return NOT_FOUND_SPACE();
    try {
      await aiPublishesIn(getDb(), viewerOf(ctx), space);
    } catch (e) {
      if (e instanceof PublishIsAPersons) return refuse("forbidden", e.message, {}, { fix: null, who: "a-person" });
      throw e;
    }
    return space.id;
  },
  run: async (ctx, a) => {
    const db = getDb();
    const viewer = viewerOf(ctx);
    const space = a.space ? await findSpace(ctx, str(a.space)) : null;
    const id =
      Array.isArray(a.pages) && a.pages.length
        ? await shareNewRoom(db, viewer, { name: a.name as string, pageIds: a.pages as string[], fromSpaceId: space?.id ?? null, preset: (a.kind as never) ?? null })
        : await createRoomFor(db, viewer, {
            for: a.fennec_deal_id ? `deal:${a.fennec_deal_id as string}` : `space:${space!.id}`,
            fennecDeal: (a.fennec_deal_id as string | undefined) ?? null,
            preset: (a.kind as string | undefined) ?? null,
            name: a.name as string,
            // Beside a deal: where its room goes when the client has no space the caller can add to, or another was meant.
            spaceId: space?.id ?? null,
            ...(a.prepared_for !== undefined ? { preparedFor: a.prepared_for as string } : {}),
          });
    return { room: await after(ctx, id), message: "Made, as a draft: nobody outside can open it until it is published (publish_room)." };
  },
  fallback: "Could not make the room.",
});

const refreshRoomDealTool = keyedTool({
  name: "refresh_room_deal",
  title: "Read a room's Fennec deal again",
  description: "As a deal room's settings, Read from Fennec: read the room's deal and its company's brand kit (colour and logo) from Fennec again, for its look and page. For the room's managers.",
  properties: ROOM_ONLY,
  required: ["room"],
  annotations: CHANGE,
  check: roomCheck,
  where: changeWhere,
  run: async (ctx, a) => {
    const access = (await roomFor(getDb(), viewerOf(ctx), str(a.room)))!;
    const read = await readRoomDeal(getDb(), access.room);
    if (!read.ok) return refuse("refused", read.message);
    return { room: await after(ctx, access.room.id), message: read.row.accent || read.row.logoType ? "Read from Fennec." : "Read from Fennec: the company's brand kit has no colour or logo." };
  },
  fallback: "Could not read the deal from Fennec.",
});

// ---- People and links ----

const listRoomPeopleTool: Tool = {
  def: {
    name: "list_room_people",
    title: "List a room's people and who waits to be let in",
    description:
      "For a room's managers, as its Share panel: everyone in the room (each invitee's id, name, address, company, whether they came by the room's link, who invited them, when they first and last opened it, and whether their link was stopped or can be copied again), " +
      "and the asks waiting at an approval step (approval_id, who asked, when). Never a link (a person copies one from Share). room_activity says who read what.",
    inputSchema: { type: "object", properties: ROOM_ONLY, required: ["room"], additionalProperties: false },
    annotations: READ,
  },
  handler: async (ctx, args) => {
    const access = await managed(ctx, args);
    if (!isAccess(access)) return access;
    const [people, asks] = await Promise.all([listInvitees(getDb(), viewerOf(ctx), access.room), waitingAsks(getDb(), access.room)]);
    return json({
      room: roomAnswer(access.room),
      people: people.map((p) => ({
        invitee_id: p.id,
        name: p.name,
        email: p.email,
        company: p.company,
        role: p.role,
        came_by_link: p.selfInvited,
        unverified: p.unverified,
        invited_by: p.invitedBy,
        invited_at: iso(p.createdAt),
        first_seen_at: p.firstSeenAt ? iso(p.firstSeenAt) : null,
        last_seen_at: p.lastSeenAt ? iso(p.lastSeenAt) : null,
        stopped_at: p.revokedAt ? iso(p.revokedAt) : null,
        blocked: p.blocked,
        link_made_before_saved_links: p.legacyToken,
      })),
      waiting_to_be_let_in: asks.map((w) => ({ approval_id: w.ask.id, name: w.name, email: w.email, step_id: w.ask.stepId, asked_at: iso(w.ask.askedAt) })),
    });
  },
};

const inviteToRoomTool = keyedTool({
  name: "invite_to_room",
  title: "Add people to a room, and send or hand back their links",
  description:
    "As a room's Share dialog: the people typed or pasted (names and addresses, one per line or comma separated), each added with a link of their own, then either sent their invitation (how \"send\", in the room's welcome message, which message replaces first) or added with nothing sent (how \"copy\"). " +
    "A published room only (publish_room first). Answers who was added; a link never enters the answer (it opens the room as that person): copy it from the room's Share panel. Only where AI writes directly in the room's space.",
  properties: {
    room: ROOM_ARG,
    people: { type: "string", description: 'The people, such as "Ada Lovelace <ada@northwind.example>, bob@northwind.example".' },
    how: { type: "string", enum: ["send", "copy"], description: "send mails each their invitation; copy adds them and sends nothing." },
    message: { type: "string", description: "The room's welcome message, saved first so what goes out says it." },
  },
  required: ["room", "people", "how"],
  annotations: OUTWARD,
  check: (a) => firstWrong(roomCheck(a), want.str(a, "people", true), want.oneOf(a, "how", ["send", "copy"], true), want.str(a, "message")),
  where: outwardWhere("Inviting people to a room"),
  run: async (ctx, a) => {
    const db = getDb();
    const viewer = viewerOf(ctx);
    const roomId = str(a.room);
    if (typeof a.message === "string") {
      await setWelcomeNote(db, viewer, roomId, a.message);
    }
    const { added } = await inviteMany(db, viewer, roomId, a.people as string);
    const people = added.map((p) => ({ invitee_id: p.id, name: p.name, email: p.email }));
    if (a.how === "send") {
      let done: { sent: string[]; skipped: string[] };
      try {
        done = await sendInvitations(db, viewer, roomId, added.map((p) => p.id));
      } catch (err) {
        // They are in the room either way, as the Share dialog says (app/(app)/rooms/[id]/people-actions.ts): a refusal
        // to send (a room past its closing day) is said with that, never as if nobody was added.
        if (!(err instanceof RoomRefusal)) throw err;
        const names = people.map((p) => p.name);
        return { room: await after(ctx, roomId), added: people, sent: [], not_sent: names, message: `${names.length === 1 ? `${names[0]} is` : `${names.length} people are`} added, but nothing was sent: ${err.message}` };
      }
      return { room: await after(ctx, roomId), added: people, sent: done.sent, not_sent: done.skipped, message: `${done.sent.length} invitation${done.sent.length === 1 ? " is" : "s are"} on the way.${done.skipped.length ? ` Not sent to ${done.skipped.join(", ")}.` : ""}` };
    }
    // Their links open the room as them (credentials): never in a tool's answer. A person copies them from Share.
    return { room: await after(ctx, roomId), added: people, message: `${added.length === 1 ? "1 person is" : `${added.length} people are`} added. Nothing was sent: copy each link from the room's Share panel, or send_room_invitations mails them.` };
  },
  fallback: "Could not add them.",
});

const sendRoomInvitationsTool = keyedTool({
  name: "send_room_invitations",
  title: "Send invitations to people already in a room",
  description: "As a person's row on Share, Send invitation: mail each named invitee their invitation (list_room_people gives their ids). A link made before Vulpes saved links is skipped and named: make them a new one (new_invitee_link). Only where AI writes directly.",
  properties: { room: ROOM_ARG, invitee_ids: { type: "array", items: { type: "string" }, description: "The invitees to mail." } },
  required: ["room", "invitee_ids"],
  annotations: OUTWARD,
  check: (a) => firstWrong(roomCheck(a), want.strs(a, "invitee_ids", true)),
  where: outwardWhere("Sending a room's invitations"),
  run: async (ctx, a) => {
    const done = await sendInvitations(getDb(), viewerOf(ctx), str(a.room), a.invitee_ids as string[]);
    return { room: await after(ctx, str(a.room)), sent: done.sent, not_sent: done.skipped, message: `${done.sent.length} invitation${done.sent.length === 1 ? " is" : "s are"} on the way.` };
  },
  fallback: "Could not send the invitations.",
});

const newInviteeLinkTool = keyedTool({
  name: "new_invitee_link",
  title: "Make a person a new room link",
  description:
    "As a person's row on Share, New link: their old link stops at once and a new one is made, mailed to them with send true. The link itself never enters a tool's answer (it opens the room as them, a credential): a person copies it from the room's Share panel. Only where AI writes directly.",
  properties: {
    room: ROOM_ARG,
    invitee_id: { type: "string", description: "The person (list_room_people)." },
    send: { type: "boolean", description: "Mail the new link to them." },
  },
  required: ["room", "invitee_id"],
  annotations: OUTWARD_DESTROY,
  check: (a) => firstWrong(roomCheck(a), want.str(a, "invitee_id", true), want.bool(a, "send")),
  where: outwardWhere("Making a person a new room link"),
  run: async (ctx, a) => {
    const made = await newInviteeLink(getDb(), viewerOf(ctx), str(a.invitee_id), { send: a.send === true });
    return { invitee_id: str(a.invitee_id), mailed: made.mailed, message: made.mailed ? "A new link is made and mailed to them; the old one stopped." : "A new link is made; the old one stopped. Copy it from the room's Share panel to hand it on." };
  },
  fallback: "Could not make a new link.",
});

const revokeRoomInviteeTool = keyedTool({
  name: "revoke_room_invitee",
  title: "Stop a person's room link",
  description: "As a person's row on Share, Stop their link: they can no longer open the room by it. new_invitee_link gives them another. confirm repeats the invitee's id. Only where AI writes directly.",
  properties: { room: ROOM_ARG, invitee_id: { type: "string", description: "The person (list_room_people)." }, confirm: { type: "string", description: "The invitee id again, to confirm." } },
  required: ["room", "invitee_id", "confirm"],
  annotations: DESTROY,
  check: (a) => firstWrong(roomCheck(a), want.str(a, "invitee_id", true)) ?? (a.confirm !== a.invitee_id ? "confirm repeats invitee_id." : null),
  where: outwardWhere("Stopping a person's room link"),
  run: async (ctx, a) => {
    await revokeInvitee(getDb(), viewerOf(ctx), str(a.invitee_id));
    return { invitee_id: str(a.invitee_id), stopped: true, message: "Their link has stopped." };
  },
  fallback: "Could not stop the link.",
});

const removeUnopenedJoinersTool = keyedTool({
  name: "remove_unopened_joiners",
  title: "Remove people who came by the link and never opened the room",
  description: "As Share's clean-up: everyone who gave a name at the room's link and never got past the join is removed. Answers how many. confirm repeats the room's id. Only where AI writes directly.",
  properties: { room: ROOM_ARG, confirm: { type: "string", description: "The room id again, to confirm." } },
  required: ["room", "confirm"],
  annotations: DESTROY,
  check: (a) => roomCheck(a) ?? (a.confirm !== a.room ? "confirm repeats room." : null),
  where: changeWhere,
  run: async (ctx, a) => {
    const removed = await removeUnopenedJoiners(getDb(), viewerOf(ctx), str(a.room));
    return { room: await after(ctx, str(a.room)), removed, message: removed === 0 ? "Nobody to remove." : `${removed} removed.` };
  },
  fallback: "Nobody was removed.",
});

const newRoomLinkTool = keyedTool({
  name: "new_room_link",
  title: "Make a new link for a room",
  description: "As Share's New link, on a room opened by its link: a new link for the room, made on purpose; the one before stops for everyone holding it. confirm repeats the room's id. read_room_link reads the link again. Only where AI writes directly.",
  properties: { room: ROOM_ARG, confirm: { type: "string", description: "The room id again, to confirm." } },
  required: ["room", "confirm"],
  annotations: OUTWARD_DESTROY,
  check: (a) => roomCheck(a) ?? (a.confirm !== a.room ? "confirm repeats room." : null),
  where: outwardWhere("Making a room a new link"),
  run: async (ctx, a) => {
    const link = await makeJoinLink(getDb(), viewerOf(ctx), str(a.room));
    return { room: await after(ctx, str(a.room)), link, message: "A new link is made; the old one stopped." };
  },
  fallback: "No new link was made.",
});

const answerRoomQuestionTool = keyedTool({
  name: "answer_room_question",
  title: "Answer a visitor's question in a room",
  description:
    "As a question on a room's Activity: reply sends your answer to the visitor alone (mailed, and shown beside the item), or answered marks it answered (true) or waiting again (false) with nothing sent. room_activity (kind question) lists the questions. Only where AI writes directly, for a reply.",
  properties: {
    room: ROOM_ARG,
    question_id: { type: "string", description: "The question (room_activity)." },
    reply: { type: "string", description: "Your answer, sent to the visitor." },
    answered: { type: "boolean", description: "Without reply: mark it answered (true) or waiting again (false)." },
  },
  required: ["room", "question_id"],
  annotations: OUTWARD,
  check: (a) => firstWrong(roomCheck(a), want.str(a, "question_id", true), want.str(a, "reply"), want.bool(a, "answered")) ?? ((a.reply === undefined) === (a.answered === undefined) ? "Send reply, or answered: one of them." : null),
  where: (ctx, a) => (a.reply !== undefined ? outwardWhere("Answering a visitor")(ctx, a) : seeWhere(ctx, a)),
  run: async (ctx, a) => {
    if (typeof a.reply === "string") {
      const done = await replyToQuestion(getDb(), viewerOf(ctx), str(a.question_id), a.reply);
      return { question_id: str(a.question_id), mailed: done.mailed, message: done.mailed ? "Sent, and shown to them beside the item." : "Saved, and shown to them beside the item. Email is not set up here, so tell them it is there." };
    }
    await markAnswered(getDb(), viewerOf(ctx), str(a.question_id), a.answered as boolean);
    return { question_id: str(a.question_id), answered: a.answered, message: a.answered ? "Marked answered. Nothing was sent." : "Marked as waiting again." };
  },
  fallback: "Could not answer the question.",
});

const setRoomAlertsTool = keyedTool({
  name: "set_room_alerts",
  title: "Choose a room's alerts",
  description: `As a room's settings, Alerts: which alerts it sends its owner (${ALERT_KINDS.join(", ")}), the whole list, and a Slack channel they also go to (\"\" for none; only while Slack is connected). Only where AI writes directly.`,
  properties: {
    room: ROOM_ARG,
    kinds: { type: "array", items: { type: "string", enum: [...ALERT_KINDS] }, description: "The alerts it sends, all of them." },
    slack_channel: { type: "string", description: 'A Slack channel (#room-alerts, or its id); "" for none.' },
  },
  required: ["room", "kinds"],
  annotations: CHANGE,
  check: (a) => firstWrong(roomCheck(a), want.strs(a, "kinds", true), want.str(a, "slack_channel")),
  where: changeWhere,
  run: async (ctx, a) => {
    await setRoomAlerts(getDb(), viewerOf(ctx), str(a.room), { kinds: a.kinds as string[], slackChannel: (a.slack_channel as string | undefined) ?? "" });
    return { room: await after(ctx, str(a.room)), kinds: (a.kinds as string[]).filter((k) => (ALERT_KINDS as readonly string[]).includes(k)), message: "Saved." };
  },
  fallback: "Could not save the alerts.",
});

const readRoomSettingsTool: Tool = {
  def: {
    name: "read_room_settings",
    title: "Read a room's settings",
    description:
      "For a room's managers, as its Settings panel: who it is prepared for, its contact, when it closes, whether each visit checks the address, the domains it lets in and turns away, how long visits are kept, its look (source and accent), its alerts and Slack channel, its welcome message, its type and owner. " +
      "With include_logo true its logo comes back as a file. Changes nothing.",
    inputSchema: { type: "object", properties: { room: ROOM_ARG, include_logo: { type: "boolean", description: "true attaches the room's logo." } }, required: ["room"], additionalProperties: false },
    annotations: READ,
  },
  handler: async (ctx, args) => {
    const access = await managed(ctx, args);
    if (!isAccess(access)) return access;
    const r = access.room;
    const settings = {
      room: roomAnswer(r),
      settings: {
        kind: r.preset,
        owner_id: r.ownerId,
        prepared_for: r.preparedFor,
        contact_email: r.contactEmail,
        closes_at: r.expiresAt ? iso(r.expiresAt) : null,
        check_address_every_visit: r.verifyEveryVisit,
        allowed_domains: r.allowedDomains,
        blocked_domains: r.blockedDomains,
        keep_visits_days: r.retentionDays,
        look: { source: r.lookSource, accent: r.accent },
        alerts: r.alertKinds,
        slack_channel: r.slackChannel,
        welcome_message: r.welcomeNote,
        fennec_deal_id: r.fennecDealId,
      },
    };
    if (args.include_logo === true) {
      const logo = await lookLogo(getDb(), r);
      if (logo) return fileToolResult({ bytes: logo.bytes, mimeType: logo.type, fileName: `room-logo.${logo.type.split("/")[1] ?? "png"}`, url: appUrl(`/rooms/${r.id}`) }, settings);
    }
    return json(settings);
  },
};

// ---- What can go in ----

const findPagesForRoomTool: Tool = {
  def: {
    name: "find_pages_for_room",
    title: "Find pages that can go in a room",
    description:
      "For a room's managers, as its page picker: the pages these words find (in one space, or every space you can read), each with its id, title, kind, space, the version a pick pins, how many pages sit under it, whether it is in the room already and why it cannot go in (kept_from_rooms); " +
      "and every space with whether this room may show its pages, whether you may let it, and why not. interactive true lists only interactive pages, for a custom front page. Changes nothing.",
    inputSchema: {
      type: "object",
      properties: { room: ROOM_ARG, query: { type: "string", description: "Words in the title." }, space: { type: "string", description: "Only this space (id or slug)." }, interactive: { type: "boolean", description: "Only interactive pages with a saved version." } },
      required: ["room"],
      additionalProperties: false,
    },
    annotations: READ,
  },
  handler: async (ctx, args) => {
    const access = await managed(ctx, args);
    if (!isAccess(access)) return access;
    const db = getDb();
    const viewer = viewerOf(ctx);
    const spaces = await pickerSpaces(db, viewer, access.room);
    const space = args.space ? await findSpace(ctx, str(args.space)) : null;
    const within = space && spaces.some((s) => s.id === space.id) ? space.id : null;
    const inRoom = new Set((await liveItems(db, access.room, { readOnly: true })).flatMap((i) => (i.pageId ? [i.pageId] : [])));
    let found = await findPages(db, viewer, { q: str(args.query), spaceId: within, limit: args.interactive === true ? 400 : undefined });
    if (args.interactive === true) found = found.filter((p) => p.kind === "artifact" && p.version !== null && spaces.some((s) => s.id === p.spaceId && s.source && !s.refused)).slice(0, 40);
    return json({
      room: roomAnswer(access.room),
      spaces: spaces.map((s) => ({ id: s.id, name: s.name, rooms_may_show: s.source, you_may_let_rooms_show: s.manage, refused: s.refused })),
      pages: found.map((p) => ({ page_id: p.id, title: cleanTitle(p).title, kind: p.kind, space_id: p.spaceId, version: p.version, version_name: p.versionName, pages_under: p.under, in_room: inRoom.has(p.id), kept_from_rooms: p.kept ?? null, url: pageUrl(p.id) })),
    });
  },
};

const askRoomsMayShowTool = keyedTool({
  name: "request_rooms_may_show",
  title: "Ask a space's managers to let rooms show its pages",
  description: "As the page picker's Ask: tell a space's managers, in their inbox, that you want this room to show its pages (find_pages_for_room says which spaces rooms may not show yet). A manager of it lets them with set_space_settings' rooms_may_show.",
  properties: { room: ROOM_ARG, space: { type: "string", description: "The space (id or slug)." } },
  required: ["room", "space"],
  annotations: CHANGE,
  check: (a) => firstWrong(roomCheck(a), want.str(a, "space", true)),
  where: seeWhere,
  run: async (ctx, a) => {
    const space = await findSpace(ctx, str(a.space));
    if (!space) return NOT_FOUND_SPACE();
    const told = await askRoomsMayShow(getDb(), { ...viewerOf(ctx), name: ctx.user.name }, str(a.room), space.id);
    return { told, message: told === 1 ? "Asked. Its manager is told in their inbox." : `Asked. Its ${told} managers are told in their inbox.` };
  },
  fallback: "Could not ask them.",
});

const findRoomReferencesTool: Tool = {
  def: {
    name: "find_room_references",
    title: "Find Fennec or Corsac documents a room can reference",
    description: `For a room's managers, as Add a document from another product: the documents in that product (app: ${REFERENCE_APPS.join(" or ")}) these words find that you may see there (Corsac: completed documents), each with its id, title and detail, read from that product as you, now. Changes nothing. add_room_reference adds one.`,
    inputSchema: { type: "object", properties: { room: ROOM_ARG, app: { type: "string", enum: [...REFERENCE_APPS], description: "Where the documents are." }, query: { type: "string", description: "Words to look for." } }, required: ["room", "app"], additionalProperties: false },
    annotations: READ,
  },
  handler: async (ctx, args) => {
    const access = await managed(ctx, args);
    if (!isAccess(access)) return access;
    if (!(REFERENCE_APPS as readonly unknown[]).includes(args.app)) return refuse("invalid-argument", `app is ${REFERENCE_APPS.join(" or ")}.`);
    const found = await findDocuments(getDb(), viewerOf(ctx), access.room.id, args.app as (typeof REFERENCE_APPS)[number], str(args.query));
    return json({ app: args.app, documents: found.offers.map((o) => ({ document_id: o.id, title: o.title, detail: o.detail })), unanswered: found.unanswered });
  },
};

const addRoomReferenceTool = keyedTool({
  name: "add_room_reference",
  title: "Add a Fennec or Corsac document to a room",
  description: "As Add a document from another product: a document from Fennec or Corsac (find_room_references) goes in the room, pinned to the version it is now; gated true opens it only after the room's steps. Only where AI writes directly.",
  properties: {
    room: ROOM_ARG,
    app: { type: "string", enum: [...REFERENCE_APPS], description: "Where the document is." },
    document_id: { type: "string", description: "The document (find_room_references)." },
    title: { type: "string", description: "Its title in the room; left out, its own." },
    summary: { type: "string", description: "A line about it in the room." },
    gated: { type: "boolean", description: "Opens only after the room's steps." },
  },
  required: ["room", "app", "document_id"],
  annotations: CHANGE,
  check: (a) => firstWrong(roomCheck(a), want.oneOf(a, "app", REFERENCE_APPS, true), want.str(a, "document_id", true), want.str(a, "title"), want.str(a, "summary"), want.bool(a, "gated")),
  where: changeWhere,
  run: async (ctx, a) => {
    const itemId = await addReference(getDb(), viewerOf(ctx), str(a.room), { app: a.app as (typeof REFERENCE_APPS)[number], documentId: a.document_id as string, title: (a.title as string | undefined) || null, summary: (a.summary as string | undefined) || null, gated: a.gated === true });
    return { room: await after(ctx, str(a.room)), item_id: itemId, message: "Added to the room, pinned to the version it is now." };
  },
  fallback: "Could not add the document.",
});

// ---- The brain's follow-up drafts ----

/** The room a follow-up draft is of, for its tool's receipt and its rule. */
async function followupRoom(ctx: McpCtx, args: Record<string, unknown>) {
  const [row] = await getDb().select({ roomId: brainFollowups.roomId }).from(brainFollowups).where(and(eq(brainFollowups.organisationId, ctx.user.organisationId), eq(brainFollowups.id, str(args.followup_id))));
  return row?.roomId ?? null;
}

const FOLLOWUP_ARG = { type: "string", description: "The draft (list_followups)." } as const;

const sendFollowupAnswerTool = keyedTool({
  name: "send_followup_answer",
  title: "Send an answer the brain drafted",
  description: "As a drafted answer on a room's Activity: send it, as you changed it (reply), to the visitor who asked, alone: mailed, and shown beside the item. Only a person who manages the room sends one, and only where AI writes directly; list_followups gives the drafts.",
  properties: { followup_id: FOLLOWUP_ARG, reply: { type: "string", description: "The answer as it should go." } },
  required: ["followup_id", "reply"],
  annotations: OUTWARD,
  check: (a) => firstWrong(want.str(a, "followup_id", true), want.str(a, "reply", true)),
  where: async (ctx, a) => {
    const room = await followupRoom(ctx, a);
    return room ? outwardWhere("Sending an answer to a visitor")(ctx, { room }) : refuse("not-found", "There is no draft with that id that you can open.");
  },
  run: async (ctx, a) => {
    const done = await sendFollowupAnswer(getDb(), viewerOf(ctx), str(a.followup_id), a.reply as string);
    return { followup_id: str(a.followup_id), mailed: done.mailed, message: done.mailed ? "Sent, and shown to them beside the item." : "Saved, and shown to them beside the item. Email is not set up here, so tell them it is there." };
  },
  fallback: "Could not send the answer.",
});

const markFollowupSentTool = keyedTool({
  name: "mark_followup_sent",
  title: "Record a follow-up sent from your own mail",
  description: "As a follow-up draft's Mark sent: record that the person sent it from their own mail, as they sent it (text); the questions it answers are marked answered. Vulpes sends nothing.",
  properties: { followup_id: FOLLOWUP_ARG, text: { type: "string", description: "What was sent." } },
  required: ["followup_id", "text"],
  annotations: CHANGE,
  check: (a) => firstWrong(want.str(a, "followup_id", true), want.str(a, "text", true)),
  where: async (ctx, a) => {
    const room = await followupRoom(ctx, a);
    if (ctx.user.kind === "agent") return PERSON_ONLY("Recording a follow-up as sent");
    return room ? seeWhere(ctx, { room }) : refuse("not-found", "There is no draft with that id that you can open.");
  },
  run: async (ctx, a) => {
    await markFollowupSent(getDb(), viewerOf(ctx), str(a.followup_id), a.text as string);
    return { followup_id: str(a.followup_id), message: "Marked sent, and the questions it answers are marked answered." };
  },
  fallback: "Could not mark it sent.",
});

const discardFollowupTool = keyedTool({
  name: "discard_followup",
  title: "Discard a follow-up draft",
  description: "As a follow-up draft's Discard, for the room's managers: the draft goes, and nothing is sent. confirm repeats the draft's id.",
  properties: { followup_id: FOLLOWUP_ARG, confirm: { type: "string", description: "The draft id again, to confirm." } },
  required: ["followup_id", "confirm"],
  annotations: DESTROY,
  check: (a) => want.str(a, "followup_id", true) ?? (a.confirm !== a.followup_id ? "confirm repeats followup_id." : null),
  where: async (ctx, a) => {
    const room = await followupRoom(ctx, a);
    if (ctx.user.kind === "agent") return PERSON_ONLY("Discarding a follow-up draft");
    return room ? seeWhere(ctx, { room }) : refuse("not-found", "There is no draft with that id that you can open.");
  },
  run: async (ctx, a) => {
    await discardFollowup(getDb(), viewerOf(ctx), str(a.followup_id));
    return { followup_id: str(a.followup_id), discarded: true, message: "Draft discarded. Nothing was sent." };
  },
  fallback: "Could not discard it.",
});

// ---- The front page ----

const listFrontLayoutsTool: Tool = {
  def: {
    name: "list_front_layouts",
    title: "List the layouts a room's front page can start from",
    description: "For a room's managers, as Front page, Start from a layout: the company's saved layouts this room may start from (each layout_id, title, where it lives, the organisation's or its space's). make_room_front_page copies one. Changes nothing.",
    inputSchema: { type: "object", properties: ROOM_ONLY, required: ["room"], additionalProperties: false },
    annotations: READ,
  },
  handler: async (ctx, args) => {
    const access = await managed(ctx, args);
    if (!isAccess(access)) return access;
    const layouts = await frontLayouts(getDb(), viewerOf(ctx), access.room.id);
    return json({ layouts: layouts.map((l) => ({ layout_id: l.id, title: l.title, space: l.space, scope: l.scope })) });
  },
};

const frontMadeOut = (made: FrontMade) => ({
  page_id: made.pageId,
  item_id: made.itemId,
  waiting: made.waiting,
  url: pageUrl(made.pageId),
  message: made.waiting ? "Saved as a draft front page. People keep the front page they have until you use this one (use_front_draft)." : "It opens the room now.",
});

const makeRoomFrontPageTool = keyedTool({
  name: "make_room_front_page",
  title: "Make a room's custom front page",
  description:
    "As Front page, Custom: an interactive page that opens the room, from your HTML (html, with a title), a copy of a saved layout (layout_id, list_front_layouts), or designed by Vulpes' AI from a brief (brief; it can take a few minutes). " +
    "It is saved as an interactive page in the room's space and opens the room at once, or, on a room that is out, waits as its draft front page until use_front_draft. Only where AI writes directly.",
  properties: {
    room: ROOM_ARG,
    html: { type: "string", description: "The page's HTML." },
    title: { type: "string", description: "The page's title." },
    layout_id: { type: "string", description: "Or a saved layout to copy." },
    brief: { type: "string", description: "Or a brief for Vulpes' AI to design it from." },
  },
  required: ["room"],
  annotations: CHANGE,
  check: (a) =>
    firstWrong(roomCheck(a), want.str(a, "html"), want.str(a, "title"), want.str(a, "layout_id"), want.str(a, "brief")) ?? ([a.html, a.layout_id, a.brief].filter((v) => v !== undefined).length !== 1 ? "Send one of html, layout_id or brief." : null),
  where: changeWhere,
  run: async (ctx, a) => {
    const db = getDb();
    const viewer = viewerOf(ctx);
    const roomId = str(a.room);
    if (typeof a.html === "string") return frontMadeOut(await makeFrontPage(db, viewer, actorOf(ctx), roomId, { title: (a.title as string | undefined) ?? null, html: a.html }));
    if (typeof a.layout_id === "string") return frontMadeOut(await frontFromLayout(db, viewer, roomId, a.layout_id, (a.title as string | undefined) ?? null));
    const designed = await designFrontPage(db, viewer, actorOf(ctx), roomId, { brief: a.brief as string, title: (a.title as string | undefined) ?? null });
    if (!designed.ok) return refuse("refused", designed.message);
    return frontMadeOut(designed);
  },
  fallback: "The page was not made.",
});

const useFrontDraftTool = keyedTool({
  name: "use_front_draft",
  title: "Use or set aside a room's draft front page",
  description: "As the draft front page's bar: use true puts it in front of the room's people at once; use false sets it aside (the room keeps the front page it has, and the page stays in the library, marked internal). Only where AI writes directly.",
  properties: { room: ROOM_ARG, use: { type: "boolean", description: "true uses it; false sets it aside." } },
  required: ["room", "use"],
  annotations: CHANGE,
  check: (a) => firstWrong(roomCheck(a), want.bool(a, "use", true)),
  where: changeWhere,
  run: async (ctx, a) => {
    if (a.use === true) {
      const pageId = await useFrontDraft(getDb(), viewerOf(ctx), str(a.room));
      return { room: await after(ctx, str(a.room)), page_id: pageId, message: "It opens the room now." };
    }
    await discardFrontDraft(getDb(), viewerOf(ctx), str(a.room));
    return { room: await after(ctx, str(a.room)), message: "The draft front page is set aside, and stays in the library marked internal." };
  },
  fallback: "The front page did not change.",
});

// ---- The gate ----

const STEP_WORDS =
  `kind is one of ${STEPS.map((k) => `"${k.kind}" (${k.label})`).join(", ")}. values are the step's fields as text, as Share's steps form posts them: ` +
  'title and intro (its words); accept-terms: pageId, version (a number, or blank for the latest), statement, askAgain ("on"); verify-email: domains, addresses; answer-questions: questions (a JSON list of { label, type, options, required, hint? }); ' +
  'owner-approval: approverId; deal-document: kind; corsac-sign: its template and roles as the form names them; and opensFor ("everyone" or "each_person"). A refusal names a field that is missing or wrong.';

const setRoomGateStepTool = keyedTool({
  name: "set_room_gate_step",
  title: "Add, change or move a step in a room's gate",
  description:
    "As Share, Steps before they can open it: with kind and values, add a step at the end of the gate; with step_id and values, change that step; with step_id and move (up or down), move it. " +
    STEP_WORDS +
    " read_room lists the gate's steps. Only where AI writes directly.",
  properties: {
    room: ROOM_ARG,
    step_id: { type: "string", description: "A step to change or move (read_room's gate)." },
    kind: { type: "string", enum: STEPS.map((k) => k.kind), description: "A new step's kind." },
    values: { type: "object", description: "The step's fields, each as text." },
    move: { type: "string", enum: ["up", "down"], description: "Move the step one place." },
  },
  required: ["room"],
  annotations: CHANGE,
  check: (a) => {
    const wrong = firstWrong(roomCheck(a), want.str(a, "step_id"), want.str(a, "kind"), want.oneOf(a, "move", ["up", "down"]));
    if (wrong) return wrong;
    if (a.values !== undefined && (typeof a.values !== "object" || a.values === null || Array.isArray(a.values) || Object.values(a.values).some((v) => typeof v !== "string"))) return "values is an object of field: text.";
    if (a.move !== undefined) return a.step_id ? null : "move needs step_id.";
    if (a.step_id) return a.values ? null : "Send values to change the step, or move.";
    return a.kind ? null : "Send kind (and values) for a new step, or step_id.";
  },
  where: changeWhere,
  run: async (ctx, a) => {
    const db = getDb();
    const viewer = viewerOf(ctx);
    const values = (a.values as Record<string, string> | undefined) ?? {};
    if (a.move) {
      await moveStep(db, viewer, str(a.step_id), a.move as "up" | "down");
      return { room: await after(ctx, str(a.room)), step_id: str(a.step_id), message: "Moved." };
    }
    if (a.step_id) {
      await updateStep(db, viewer, str(a.step_id), values);
      return { room: await after(ctx, str(a.room)), step_id: str(a.step_id), message: "Saved." };
    }
    const id = await addStep(db, viewer, str(a.room), a.kind as string, values);
    return { room: await after(ctx, str(a.room)), step_id: id, message: "Step added." };
  },
  fallback: "Could not change the step.",
});

const removeRoomGateStepTool = keyedTool({
  name: "remove_room_gate_step",
  title: "Remove a step from a room's gate",
  description: "As a step's Remove: it leaves the gate, and the items that opened after it open after the next step instead. confirm repeats the step's id. Only where AI writes directly.",
  properties: { room: ROOM_ARG, step_id: { type: "string", description: "The step (read_room's gate)." }, confirm: { type: "string", description: "The step id again, to confirm." } },
  required: ["room", "step_id", "confirm"],
  annotations: DESTROY,
  check: (a) => firstWrong(roomCheck(a), want.str(a, "step_id", true)) ?? (a.confirm !== a.step_id ? "confirm repeats step_id." : null),
  where: changeWhere,
  run: async (ctx, a) => {
    await removeStep(getDb(), viewerOf(ctx), str(a.step_id));
    return { room: await after(ctx, str(a.room)), step_id: str(a.step_id), message: "Step removed." };
  },
  fallback: "Could not remove the step.",
});

const publishRoomTermsTool = keyedTool({
  name: "publish_room_terms",
  title: "Publish the newest version of a step's terms",
  description: "As an Accept terms step's Publish: the step asks for its terms page's newest version from now on (people who accepted an older one are asked again where the step says so). Answers the version. Only where AI writes directly.",
  properties: { room: ROOM_ARG, step_id: { type: "string", description: "The Accept terms step." } },
  required: ["room", "step_id"],
  annotations: OUTWARD,
  check: (a) => firstWrong(roomCheck(a), want.str(a, "step_id", true)),
  where: outwardWhere("Publishing a step's terms"),
  run: async (ctx, a) => {
    const version = await publishTerms(getDb(), viewerOf(ctx), str(a.step_id));
    return { step_id: str(a.step_id), version, message: `Version ${version} of the terms is published.` };
  },
  fallback: "Could not publish the terms.",
});

const decideRoomApprovalTool = keyedTool({
  name: "decide_room_approval",
  title: "Let someone into a room, or decline them",
  description:
    "As an approval step's ask on a room's Activity: let the person in (approved; they are told by email where mail is set up) or decline them. For the person the step names and the room's managers; a decision can be changed. list_room_people lists the asks. Only where AI writes directly.",
  properties: { room: ROOM_ARG, approval_id: { type: "string", description: "The ask (list_room_people's waiting_to_be_let_in)." }, decision: { type: "string", enum: ["approved", "declined"], description: "Let them in, or not." } },
  required: ["room", "approval_id", "decision"],
  annotations: OUTWARD,
  check: (a) => firstWrong(roomCheck(a), want.str(a, "approval_id", true), want.oneOf(a, "decision", ["approved", "declined"], true)),
  where: outwardWhere("Letting someone into a room"),
  run: async (ctx, a) => {
    await decideApproval(getDb(), viewerOf(ctx), str(a.approval_id), a.decision as "approved" | "declined");
    return { approval_id: str(a.approval_id), decision: a.decision, message: a.decision === "approved" ? "Let in." : "Declined." };
  },
  fallback: "Could not record the decision.",
});

const sendRoomDocumentTool = keyedTool({
  name: "send_room_document",
  title: "Send a new signing document through Corsac",
  description: "As a Sign in Corsac step's Send a new document: Corsac sends each person waiting at the step a new document to sign. Answers how many. Only where AI writes directly.",
  properties: { room: ROOM_ARG, step_id: { type: "string", description: "The signing step." } },
  required: ["room", "step_id"],
  annotations: OUTWARD,
  check: (a) => firstWrong(roomCheck(a), want.str(a, "step_id", true)),
  where: outwardWhere("Sending a document to sign"),
  run: async (ctx, a) => {
    const n = await sendNewDocuments(getDb(), viewerOf(ctx), str(a.step_id));
    return { step_id: str(a.step_id), sent: n, message: n === 1 ? "A new document is on its way through Corsac." : `${n} new documents are on their way through Corsac.` };
  },
  fallback: "Could not send a new document.",
});

const listSigningTemplatesTool: Tool = {
  def: {
    name: "list_signing_templates",
    title: "List Corsac's templates for a signing step",
    description: "As a Sign in Corsac step's form: the templates the organisation shares with Vulpes in Corsac (each id, title, test mode and roles), or, with template_id, one template's fields too. Read from Corsac now. Changes nothing.",
    inputSchema: { type: "object", properties: { template_id: { type: "string", description: "One template, with its fields." } }, additionalProperties: false },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const conn = connection();
    if (!conn) return refuse("refused", "Corsac is not connected on this Vulpes.", {}, { fix: "Whoever runs it connects Corsac (Foxden Admin's Products page).", who: "operator" });
    try {
      if (typeof args.template_id === "string") return json({ template: await templateDetail(conn, args.template_id) });
      return json({ templates: await sharedTemplates(conn) });
    } catch (err) {
      if (err instanceof CorsacError && err.status === 404) return refuse("not-found", "Corsac does not show that template to Vulpes any more: share it with the whole organisation there.");
      return refuse("busy", "Corsac did not answer just now. Try again in a moment.");
    }
  },
};

export const roomMoreTools: Tool[] = [
  createRoomTool,
  refreshRoomDealTool,
  listRoomPeopleTool,
  inviteToRoomTool,
  sendRoomInvitationsTool,
  newInviteeLinkTool,
  revokeRoomInviteeTool,
  removeUnopenedJoinersTool,
  newRoomLinkTool,
  answerRoomQuestionTool,
  setRoomAlertsTool,
  readRoomSettingsTool,
  findPagesForRoomTool,
  askRoomsMayShowTool,
  findRoomReferencesTool,
  addRoomReferenceTool,
  sendFollowupAnswerTool,
  markFollowupSentTool,
  discardFollowupTool,
  listFrontLayoutsTool,
  makeRoomFrontPageTool,
  useFrontDraftTool,
  setRoomGateStepTool,
  removeRoomGateStepTool,
  publishRoomTermsTool,
  decideRoomApprovalTool,
  sendRoomDocumentTool,
  listSigningTemplatesTool,
];
