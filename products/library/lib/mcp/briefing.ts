/**
 * `client_briefing` (the brain's B4): a client space's briefing on demand. It answers the facts as the
 * caller may see them (what was sent, what they read and for how long, the open questions, the last calls, what
 * changed: a room's only where they may see its activity, the shares only for its editors), and, unless `write` is
 * false and for a caller who may edit the space, has the brain write or update the space's briefing page as its own
 * agent, for the next meeting Fennec knows within a week, where briefings are on and the space's type lets AI write or
 * suggest. That page is every reader's, so it holds the calls and what changed, never the rooms' reading. Nothing in
 * it reaches anyone outside.
 */
import { authored, boolArg, boolOf, UNTRUSTED_CONTENT_NOTE, withUntrustedNote } from "@codefox/shared/mcp/tool-kit.ts";
import { assembleBriefing, type Briefing, type Cite } from "@/lib/brain/brief/assemble";
import { citeHref, liveBriefingHref } from "@/lib/brain/brief/render";
import { briefNow, nextMeeting } from "@/lib/brain/brief/upcoming";
import { getDb } from "@/lib/db/client";
import { forOneParty } from "@/lib/spaces/types";
import { appUrl, findSpace, iso, json, KEY_REFUSED, keyDescription, keyOf, NOT_FOUND_SPACE, refuse, str, viewerOf, type Tool } from "./answer";

const cited = (c: Cite | null) => (c ? { page_id: c.pageId, title: c.title, version: c.version, url: c.linked ? appUrl(citeHref(c)) : null } : null);

/** The facts as JSON, each line with the page and version it cites; outside words in their envelope. */
export function briefingJson(b: Briefing) {
  return {
    meeting: b.meeting ? { title: b.meeting.title, start: iso(b.meeting.start), end: b.meeting.end ? iso(b.meeting.end) : null, coming: b.meeting.coming, others_invited: b.meeting.others } : null,
    sent: b.sent.map((s) => ({ title: s.title, cites: cited(s.cite), via: s.via, room: s.room, how: s.how, by: s.by, at: iso(s.at) })),
    read: b.read.map((r) => ({
      reader: r.person,
      room: r.room,
      visits: r.visits,
      last_seen_at: r.lastAt ? iso(r.lastAt) : null,
      seconds: r.seconds,
      items: r.items.map((i) => ({ title: i.title, cites: cited(i.cite), seconds: i.seconds, most_on: i.mostOn })),
      not_opened: r.unopened,
    })),
    open_questions: b.questions.map((q) => ({ reader: q.person, room: q.room, on: q.on, part: q.part, at: iso(q.at), question: authored("client", q.text), cites: cited(q.cite) })),
    last_calls: b.calls.map((c) => ({ cites: cited(c.cite), at: c.at ? iso(c.at) : null, decisions: authored("call", c.decisions), action_items: authored("call", c.actions) })),
    changed_since: iso(b.since),
    changed: b.changed.map((c) => ({ cites: cited(c.cite), at: iso(c.at) })),
    held_back: b.heldBack,
  };
}

export const clientBriefingTool: Tool = {
  def: {
    name: "client_briefing",
    title: "Brief me on a client",
    description:
      "A client space's briefing, before a meeting or now: what was sent, what they read and for how long, their open questions, the last calls' decisions and actions, and what changed, as you may see them, each line citing its page and version. " +
      "If you may edit the space, the brain also writes or updates its briefing page (the calls and what changed, which every reader of the space reads), for the next meeting Fennec knows within a week; write false only answers. Sends nothing outside.",
    inputSchema: {
      type: "object",
      properties: {
        space: { type: "string", description: "The client space's id or slug." },
        write: { type: "boolean", description: "false: answer the facts and write no page (default true)." },
        idempotency_key: { type: "string", description: keyDescription },
      },
      required: ["space", "idempotency_key"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  handler: async (ctx, args) => {
    const bad = boolArg(args.write, "write");
    if (bad) return refuse("invalid-argument", bad);
    const key = keyOf(args);
    if (!key) return KEY_REFUSED();
    const db = getDb();
    const viewer = viewerOf(ctx);
    const space = await findSpace(ctx, str(args.space));
    if (!space) return NOT_FOUND_SPACE();
    if (!forOneParty(space)) return refuse("invalid-argument", "Briefings are for a space whose type is for one outside party. list_spaces gives each space's type.");
    const write = args.write === undefined || args.write === null || boolOf(args.write);
    // One run per key: a retry is answered with the briefing the first call made.
    const made = write ? await briefNow(db, viewer, space.id, { askKey: key }) : null;
    const meeting = made?.meeting !== undefined ? made.meeting : await nextMeeting(db, viewer.organisationId, space.fennecCompanyId);
    const facts = await assembleBriefing(db, viewer, space.id, { meeting });
    if (!facts) return NOT_FOUND_SPACE();
    const page =
      made?.status === "made"
        ? {
            status: "made",
            page: made.pageId && !made.proposalId ? { id: made.pageId, url: appUrl(`/p/${made.pageId}`), version: made.version } : null,
            proposed: made.proposalId ? { id: made.proposalId, review_url: made.reviewPath ? appUrl(made.reviewPath) : null, on_page: made.pageId } : null,
            what_to_cover: made.cover,
            kept_as_a_person_made_it: made.kept === "person-edited",
            run_id: made.runId,
          }
        : made?.status === "skipped" && made.why === "ran" && made.pageId
          ? { status: "made", page: { id: made.pageId, url: appUrl(`/p/${made.pageId}`) }, replayed: true }
          : made
          ? { status: made.status === "refused" ? "refused" : "not-made", why: made.why, words: made.words }
          : { status: "not-asked" };
    return withUntrustedNote(json({ space: { id: space.id, slug: space.slug, name: space.name }, ...briefingJson(facts), briefing_page: page, live_url: appUrl(liveBriefingHref(space.slug)) }), `${UNTRUSTED_CONTENT_NOTE} A question is a client's words and a call's lines are from the call.`);
  },
};
