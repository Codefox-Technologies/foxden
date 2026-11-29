/**
 * The setup file over MCP (build phase release 6, item 1; lib/setup/): `export_configuration` reads the
 * organisation's configuration as one file, and `apply_configuration` applies one, a dry run unless told otherwise.
 * An admin's, as Settings, Organisation's "Download this setup" and "Apply a setup" are, and through the same service.
 * Over MCP, a switch that lets AI do more is listed as `skipped` with why, never applied (lib/setup/apply.ts), but for
 * the choices a new organisation starts with, which apply there as on screen (a type's agents, a part of
 * the brain switched on, its options that widen who reads).
 * `add_starter_templates` is Settings, Templates' one step (lib/templates/starters.ts), an admin's too.
 */
import { getDb } from "@/lib/db/client";
import { SetupRefusal } from "@/lib/setup/format";
import { exportSetup } from "@/lib/setup/read";
import { eq } from "drizzle-orm";
import { ensurePersonalSpace } from "@/lib/auth/provision";
import { users } from "@/lib/db/schema";
import { applySetup, type SetupResult } from "@/lib/setup/apply";
import { addStarterTemplates, starterState, type StartersAdded } from "@/lib/templates/starters";
import { ADMIN_ONLY, json, KEY_REFUSED, KEY_REUSED, keyDescription, keyOf, oncePerKey, refuse, refuseThrown, viewerOf, WRITE, type Tool } from "./answer";

/** Release 2's refusal rule (lib/mcp/refusals.ts): an admin can, and the organisation's admins are named. */
const ADMINS_ONLY = () => ADMIN_ONLY("Only a manager reads or applies the organisation's setup, and an agent identity is never one.");

export const exportConfigurationTool: Tool = {
  def: {
    name: "export_configuration",
    title: "Export this install's setup",
    description:
      'Read only, for a manager: the organisation\'s configuration as one file (format "library-setup"), as Settings, Organisation\'s "Download this setup" gives it. ' +
      "Space types, shared and mirrored spaces and their settings (a mirror's repository, branch and paths, never its key), templates with their pages' text, " +
      "room types (the four every company starts with as a manager saved them, and its own), the brand, and what a manager set of Ask, hybrid search (for the organisation, and each space's switch), notification defaults, each product's links, Fennec's default manager and the brain (each part on or off, its cap and options, and each space's switches). " +
      "Keyed by what never changes (a type's key, a space's slug, a page key or title), never by id, so apply_configuration takes it on another install. " +
      "No people (nor the agent the brain acts as), keys, secrets, pages other than templates, rooms or history. left_out says what it could not carry.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  handler: async (ctx) => {
    if (ctx.user.role !== "admin" || ctx.user.kind === "agent") return ADMINS_ONLY();
    const { setup, leftOut } = await exportSetup(getDb(), viewerOf(ctx));
    return json({ configuration: setup, left_out: leftOut });
  },
};

export const applyConfigurationTool: Tool = {
  def: {
    name: "apply_configuration",
    title: "Apply a setup",
    description:
      "For a manager: apply a setup that export_configuration wrote. A dry run unless dry_run is false: each change (part, key, kind: added, changed, archived, restored, kept or skipped, " +
      "with detail), a summary and warnings, and nothing changed. Matched by key; nothing is ever deleted, and what the file does not name is left alone. kept says what this install refused, and why. " +
      "What lets AI, or more people, do more (a space opened to more readers, AI edits saving at once, Ask, Ask reading a space, hybrid search switched on for a space, outside sharing, a mirror's readers, a cap of the brain raised, or an AI option of it turned on or raised) is skipped here and named: a person applies it on Settings, Organisation. A type's agents and link_mentions, a part of the brain switched on, and its options that widen who reads (every matched call, a space for a company with none, a deal's stage, a moment) apply here as on screen. " +
      "Hybrid search switched on for the organisation applies here, as set_hybrid_search does, and its change's detail says what that sends to the embedding provider, and where. " +
      "A file this Library cannot read changes nothing and says why.",
    inputSchema: {
      type: "object",
      properties: {
        configuration: { type: "object", description: "The setup, as export_configuration returns it under configuration." },
        dry_run: { type: "boolean", description: "Default true: say what would change and change nothing. false applies it." },
        idempotency_key: { type: "string", description: `${keyDescription} A dry run keeps none.` },
      },
      required: ["configuration", "idempotency_key"],
      additionalProperties: false,
    },
    // It adds and changes, never deletes: only a revert undoes what was written (tools.contract.test.ts).
    annotations: WRITE,
  },
  handler: async (ctx, args) => {
    const key = keyOf(args);
    if (!key) return KEY_REFUSED();
    if (ctx.user.role !== "admin" || ctx.user.kind === "agent") return ADMINS_ONLY();
    if (args.dry_run !== undefined && typeof args.dry_run !== "boolean") return refuse("invalid-argument", "dry_run is true or false.");
    if (!args.configuration || typeof args.configuration !== "object" || Array.isArray(args.configuration)) return refuse("invalid-argument", "configuration is the setup, as export_configuration returns it.");
    const viewer = viewerOf(ctx);
    const configuration = args.configuration;
    const run = (db: Parameters<typeof applySetup>[0], dryRun: boolean) => applySetup(db, viewer, configuration, { dryRun, by: "mcp", sessionId: ctx.sessionId });
    const answer = (r: SetupResult, replayed: boolean) => json({ dry_run: r.dryRun, changes: r.changes, summary: r.summary, warnings: r.warnings, replayed });
    try {
      if (args.dry_run !== false) return answer(await run(getDb(), true), false);
      // An organisation's setup is in no space: the receipt is kept against the admin's personal space, as set_suite_links' is.
      const [me] = await getDb().select({ email: users.email }).from(users).where(eq(users.id, viewer.id));
      const personal = await ensurePersonalSpace(getDb(), { id: viewer.id, organisationId: viewer.organisationId, email: me!.email });
      let applied: SetupResult | null = null;
      const done = await oncePerKey(viewer, key, personal, ["apply_configuration", configuration], async (tx) => {
        applied = await run(tx, false);
      });
      if (!done.ok) return KEY_REUSED();
      // A retry applied nothing twice: what it answers is what is still to change now, which is usually nothing.
      return answer(applied ?? (await run(getDb(), true)), done.replayed);
    } catch (err) {
      if (err instanceof SetupRefusal) return refuse("invalid-argument", err.message);
      return refuseThrown(err, "Could not apply that setup. Nothing was changed.");
    }
  },
};

export const addStarterTemplatesTool: Tool = {
  def: {
    name: "add_starter_templates",
    title: "Add the starter templates",
    description:
      'For a manager, as Settings, Templates\' "Add the starter templates": adds the starter templates the organisation lacks (Person, Company, Project, Meeting, Decision and Instructions for agents, matched by title) ' +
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
      // The organisation's templates are in no one space: the receipt is kept against the admin's personal space, as apply_configuration's is.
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
