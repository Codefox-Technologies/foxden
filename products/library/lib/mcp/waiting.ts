import { getDb } from "@/lib/db/client";
import { WAITING_KINDS, WAITING_LIST_MAX, waitingFor, type WaitingKind } from "@/lib/waiting/read";
import { countWords, waitingHref } from "@/lib/waiting/words";
import { appUrl, findSpace, int, iso, json, NOT_FOUND_SPACE, refuse, str, viewerOf, type Tool } from "./answer";

const LIMIT = 50;

/**
 * `list_waiting` (H10; lib/waiting/read.ts): what waits for the person you act
 * for to review, with the same rights as their Waiting for you screen: the suggestions on docs in spaces they may edit,
 * the pages proposed there and the gardener's mark and merge suggestions, none of their own, oldest first, with how many
 * wait in each space. Read only. Nothing over MCP accepts or turns one down: reviewing is a person's act on screen,
 * so each item carries its `review_url` for the person to open. An agent
 * identity never reviews, so nothing waits for it, and it is refused.
 */
export const listWaitingTool: Tool = {
  def: {
    name: "list_waiting",
    title: "What waits for you to review",
    description:
      "As the person you act for, what waits for them to accept or turn down, as their Waiting for you screen shows it: suggested edits on docs in spaces they may edit, " +
      "pages proposed there, and the gardener's suggestions to mark a file as another format of a doc or to merge two pages with one title; never their own, and never in a space they cannot open. " +
      "spaces has each space's counts by kind (suggestion, page, mark, merge) and its oldest; items the oldest first, each with who proposed it, when, how many days it has waited, " +
      "whether that is past the organisation's days for waiting long (overdue), one line on why, credential_flagged (its review warns of what looks like a password or key), " +
      "for a suggestion how many changes wait and, when the page has moved on since it was made, based_on_version and page_version, and review_url. " +
      "Read only: no tool accepts or turns these down; give the person review_url. " +
      "An agent identity reviews nothing, so it is refused.",
    inputSchema: {
      type: "object",
      properties: {
        space: { type: "string", description: "Only this space, by its id or slug (list_spaces)." },
        kind: { type: "string", enum: [...WAITING_KINDS], description: "Only this kind: suggestion, page (a proposed page), mark or merge." },
        limit: { type: "integer", minimum: 1, maximum: WAITING_LIST_MAX, description: `How many items to list, oldest first (default ${LIMIT}); counts are always whole.` },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  handler: async (ctx, args) => {
    if (ctx.user.kind === "agent") {
      return refuse("forbidden", "An agent identity reviews nothing: a suggestion or a proposed page is accepted or turned down by a person, so nothing waits for an agent.", {}, { fix: "Ask a person who edits the space to look at Waiting for you.", who: "a-person" });
    }
    const limit = int(args.limit, "limit", { min: 1, max: WAITING_LIST_MAX, fallback: LIMIT });
    if (typeof limit === "string") return refuse("invalid-argument", limit);
    if (args.kind !== undefined && !(WAITING_KINDS as readonly unknown[]).includes(args.kind)) return refuse("invalid-argument", `kind is one of ${WAITING_KINDS.join(", ")}.`);
    let spaceId: string | undefined;
    let slug: string | undefined;
    if (args.space !== undefined) {
      const space = await findSpace(ctx, str(args.space));
      if (!space) return NOT_FOUND_SPACE();
      [spaceId, slug] = [space.id, space.slug];
    }
    const w = await waitingFor(getDb(), viewerOf(ctx), { space: spaceId, kinds: args.kind ? [args.kind as WaitingKind] : undefined, limit });
    return json({
      total: w.total,
      overdue_after_days: w.overdueDays,
      spaces: w.spaces.map((s) => ({ space: { id: s.id, slug: s.slug, name: s.name }, counts: s.counts, total: s.total, oldest_at: iso(s.oldest), url: appUrl(waitingHref(s.slug)) })),
      items: w.items.map((i) => ({
        kind: i.kind,
        id: i.id,
        space: i.space,
        page: i.page ? { page_id: i.page.id, title: i.page.title } : null,
        title: i.title,
        other: i.other ? { page_id: i.other.id, title: i.other.title } : null,
        by: { name: i.by.name, kind: i.by.kind },
        from_ai: i.fromAi,
        reason: i.reason,
        waiting_since: iso(i.since),
        days: i.days,
        overdue: i.overdue,
        credential_flagged: i.credentialFlagged,
        ...(i.kind === "suggestion" ? { changes: i.changes.length, based_on_version: i.moved?.from ?? null, page_version: i.moved?.to ?? null } : {}),
        review_url: appUrl(i.href),
      })),
      truncated: w.items.length < w.total,
      url: appUrl(waitingHref(slug)),
      message: w.total ? `${countWords(Object.fromEntries(WAITING_KINDS.map((k) => [k, w.spaces.reduce((n, s) => n + s.counts[k], 0)])) as Record<WaitingKind, number>)} ${w.total === 1 ? "waits" : "wait"} for review.` : "Nothing waits for review.",
    });
  },
};
