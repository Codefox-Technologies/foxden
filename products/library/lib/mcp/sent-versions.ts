/**
 * `sent_versions` (build phase release 2, item 4; lib/history/sent-versions.ts): the versions people sent, of the
 * pages with one key, across every space the caller can read, or in the one space it names. Where an agent finds
 * examples of good work, such as other clients' decks, with no mark to keep. Read only; it sends nothing.
 */
import { getDb } from "@/lib/db/client";
import { pageKeyProblem } from "@/lib/pages/keys";
import { SENT_VERSIONS_MAX, sentVersions } from "@/lib/history/sent-versions";
import { findSpace, int, iso, json, NOT_FOUND_SPACE, pageUrl, refuse, str, viewerOf, type Tool } from "./answer";

export const sentVersionsTool: Tool = {
  def: {
    name: "sent_versions",
    title: "Versions people sent, by key",
    description:
      "The versions people sent outside, of the pages with this key (save_page's), across every space you can read (or the one space you name), newest first: examples of work people signed off, such as other clients' decks (key \"deck\"). " +
      "Sent is a room add or publish (an item's open cut), an email or link share pinned to the version, or a send a person recorded as made another way (via \"outside\", with their note; record_sent); each entry names its page, space, version, and who sent it and when. " +
      `Read one with read_page and its version. At most ${SENT_VERSIONS_MAX} an answer; more says whether there were more.`,
    inputSchema: {
      type: "object",
      properties: {
        key: { type: "string", description: 'A page key, such as "deck".' },
        limit: { type: "integer", minimum: 1, maximum: SENT_VERSIONS_MAX, description: "How many versions (default 20)." },
        space: { type: "string", description: "One space's id or slug, for its sent versions only; omit it for every space you can read." },
      },
      required: ["key"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  handler: async (ctx, args) => {
    const problem = pageKeyProblem(args.key);
    if (problem) return refuse("invalid-argument", problem);
    const limit = int(args.limit, "limit", { min: 1, max: SENT_VERSIONS_MAX, fallback: 20 });
    if (typeof limit === "string") return refuse("invalid-argument", limit);
    const space = args.space !== undefined ? await findSpace(ctx, str(args.space)) : null;
    if (args.space !== undefined && !space) return NOT_FOUND_SPACE();
    const found = await sentVersions(getDb(), { ...viewerOf(ctx), kind: ctx.user.kind }, str(args.key), limit as number, { spaceId: space?.id });
    return json({
      key: str(args.key),
      versions: found.versions.map((v) => ({
        page: { id: v.page.id, title: v.page.title, kind: v.page.kind, url: pageUrl(v.page.id) },
        space: v.space,
        version: v.version,
        version_name: v.name,
        sent_at: iso(v.sentAt),
        sent: v.sends.map((s) =>
          s.via === "room"
            ? { via: "room", room: s.room, action: s.action, by: s.by, at: iso(s.at) }
            : s.via === "share"
              ? { via: "share", kind: s.kind, by: s.by, at: iso(s.at) }
              : { via: "outside", note: s.note, by: s.by, at: iso(s.at) },
        ),
      })),
      more: found.more,
    });
  },
};
