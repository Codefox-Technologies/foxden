/** `add_starter_templates`: the starter templates and every type's instructions for agents, in one step (lib/templates/starters.ts). */
import { getDb } from "@/lib/db/client";
import { eq } from "drizzle-orm";
import { ensurePersonalSpace } from "@/lib/auth/provision";
import { users } from "@/lib/db/schema";
import { addStarterTemplates, starterState, type StartersAdded } from "@/lib/templates/starters";
import { ADMIN_ONLY, json, KEY_REFUSED, KEY_REUSED, keyDescription, keyOf, oncePerKey, refuseThrown, viewerOf, WRITE, type Tool } from "./answer";

export const addStarterTemplatesTool: Tool = {
  def: {
    name: "add_starter_templates",
    title: "Add the starter templates",
    description:
      'For a manager: adds the starter templates the organisation lacks (Person, Company, Project, Meeting, Decision and Instructions for agents, matched by title) ' +
      "to a space named Templates, and makes every space type with no instructions for agents follow Instructions for agents, so describe_library's read_first names what to read before writing in each of its spaces. " +
      "Nothing that exists changes: a starter here already and a type's own instructions are left as they are, and a second call adds nothing. The pages are written in your session, so revert_ai_session takes them back, and puts each type's instructions back as they were. " +
      "Answers added, kept, space, space_types_instructed and space_types_kept.",
    inputSchema: { type: "object", properties: { idempotency_key: { type: "string", description: keyDescription } }, required: ["idempotency_key"], additionalProperties: false },
    annotations: WRITE,
  },
  handler: async (ctx, args) => {
    const key = keyOf(args);
    if (!key) return KEY_REFUSED();
    if (ctx.user.role !== "admin" || ctx.user.kind === "agent") return ADMIN_ONLY("Only a manager adds the starter templates, and an agent identity is never one.");
    const viewer = viewerOf(ctx);
    const answer = (r: StartersAdded, replayed: boolean) =>
      json({
        added: r.added,
        kept: r.kept,
        space: r.space,
        space_types_instructed: r.instructed,
        space_types_kept: r.typesKept,
        replayed,
        message:
          r.added.length || r.instructed.length
            ? "Read describe_library again: read_first names the instructions to read before writing in each space."
            : "Nothing to add: the organisation has every starter template, and every space type has instructions for agents.",
      });
    try {
      // The organisation's templates are in no one space: the receipt is kept against the admin's personal space.
      const [me] = await getDb().select({ email: users.email }).from(users).where(eq(users.id, viewer.id));
      const personal = await ensurePersonalSpace(getDb(), { id: viewer.id, organisationId: viewer.organisationId, email: me!.email });
      let added: StartersAdded | null = null;
      const done = await oncePerKey(viewer, key, personal, ["add_starter_templates"], async (tx) => {
        added = await addStarterTemplates(tx, viewer, { mcpSessionId: ctx.sessionId });
      });
      if (!done.ok) return KEY_REUSED();
      if (added) return answer(added, false);
      const now = await starterState(getDb(), viewer);
      return answer({ added: [], kept: now.kept, space: null, instructed: [], typesKept: now.typesKept }, true);
    } catch (err) {
      return refuseThrown(err, "Could not add the starter templates.");
    }
  },
};
