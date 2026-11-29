import { gardenNote } from "@/lib/brain/garden/note";
import { getDb } from "@/lib/db/client";
import { LINT_LIMIT, LINT_MAX, lintSpace } from "@/lib/pages/lint";
import { MAX_STALE_DAYS } from "@/lib/spaces/types";
import { findSpace, int, iso, json, NOT_FOUND_SPACE, refuse, str, viewerOf, type Tool } from "./answer";

/**
 * `lint` (build phase release 5, item 6; lib/pages/lint.ts): what to tidy in a space, with no AI, under the caller's own
 * access. A page they cannot read is never counted or named (lib/pages/lint.int.test.ts holds it). Read only. Release
 * 7's `gardener` (B3, lib/brain/garden/note.ts) says what the brain's gardener last did here and when it tends next.
 */
export const lintTool: Tool = {
  def: {
    name: "lint",
    title: "What to tidy in a space",
    description:
      "A space's health, with no AI, counting and naming only pages you can read: orphans (nothing links to them and they link to nothing; folders, templates and the instructions page left out), " +
      "unresolved_links, stale (unchanged for longer than the space's type allows, unless a reviewed property dates a later look), duplicate_names (two pages answering to one title or alias), " +
      "no_sources (a page asked for sources, by its own sources property or its type's template, whose sources is empty), supersedes (chains that fork or loop) " +
      "and backlinks_changed (a page linking to it changed since it did, outside its own AI session: it may be behind). counts has each total. Fix what it lists, then lint again. " +
      "gardener says when the brain's gardener last tended the space, what it changed and what waits for review.",
    inputSchema: {
      type: "object",
      properties: {
        space: { type: "string", description: "The space's id or slug (list_spaces)." },
        stale_days: { type: "integer", minimum: 1, maximum: MAX_STALE_DAYS, description: "Days unchanged before a page is stale, for this call; its type's setting otherwise." },
        limit: { type: "integer", minimum: 1, maximum: LINT_MAX, description: `How many of each check to list (default ${LINT_LIMIT}).` },
      },
      required: ["space"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  handler: async (ctx, args) => {
    const space = await findSpace(ctx, str(args.space));
    if (!space) return NOT_FOUND_SPACE();
    const limit = int(args.limit, "limit", { min: 1, max: LINT_MAX, fallback: LINT_LIMIT });
    if (typeof limit === "string") return refuse("invalid-argument", limit);
    const staleDays = int(args.stale_days, "stale_days", { min: 1, max: MAX_STALE_DAYS });
    if (typeof staleDays === "string") return refuse("invalid-argument", staleDays);
    const lint = await lintSpace(getDb(), viewerOf(ctx), space.id, { limit, staleDays });
    if (!lint) return NOT_FOUND_SPACE();
    const total = Object.values(lint.counts).reduce((a, b) => a + b, 0);
    const note = await gardenNote(getDb(), viewerOf(ctx), space);
    return json({
      space: { id: space.id, slug: space.slug, name: space.name },
      ...lint,
      gardener: {
        last_run: note.last ? { run_id: note.last.runId, at: iso(note.last.at), status: note.last.status, reason: note.last.reason, pages_changed: note.last.pages, suggested: note.last.suggestions } : null,
        waiting: note.waiting,
        accepted: note.accepted,
        rejected: note.rejected,
        next_at: note.next ? iso(note.next) : null,
        off_reason: note.off,
      },
      message: total ? `${total} thing${total === 1 ? "" : "s"} to tidy in ${space.name}.` : `Nothing to tidy in ${space.name}.`,
    });
  },
};
