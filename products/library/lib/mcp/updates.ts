/**
 * Settings, Updates over MCP, as every Foxden product has it (Cape's install_update, the others' apply_update):
 * `describe_updates` reads which build runs and whether a newer one is out, and `apply_update` installs the latest, a
 * manager's, through the same code Settings, Updates runs (lib/updater.ts `libraryUpdatesStatus`, `applyLibraryUpdate`,
 * which `/api/settings/updates` calls too). The updater sidecar snapshots the database, rolls the new build and puts the
 * previous one back if it does not come up healthy.
 *
 * Connected to Foxden Admin, Library's updates are Admin's (a setting has one home; product owner): its
 * Products page updates and restarts every product, and Settings, Updates leads there. The status answer says so
 * (`in_admin`, Admin's address), and apply_update says where Admin's page is; the sidecar still takes the request.
 */
import { serverSetupUrl } from "@/lib/settings/workspace";
import { applyLibraryUpdate, libraryUpdatesStatus } from "@/lib/updater";
import type { McpCtx } from "./auth";
import { ADMIN_ONLY, json, refuse, type Tool } from "./answer";
import { keyedTool, personalSpaceOf, READ, want } from "./kit";

const MANAGERS_ONLY = () => ADMIN_ONLY("Only a manager reads or updates this install.");

/** Where a connected Library's updates are run: Admin's Products page, or null on a Library running alone. */
function inAdmin(): string | null {
  const setup = serverSetupUrl();
  return setup ? `${new URL(setup).origin}/products` : null;
}

export const describeUpdatesTool: Tool = {
  def: {
    name: "describe_updates",
    title: "Read this install's update status",
    description:
      "For a manager, as Settings, Updates: the build running now, whether a newer one is published (check.latest is the tag apply_update takes), whether one-click update is set up, and how the last update went. " +
      "Connected to Foxden Admin, Library's updates are run from Admin's Products page: in_admin gives its address (null on a Library running alone). Changes nothing.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: READ,
  },
  handler: async (ctx: McpCtx) => {
    if (ctx.user.role !== "admin") return MANAGERS_ONLY();
    const status = await libraryUpdatesStatus();
    return json({ updates: JSON.parse(JSON.stringify(status)) as Record<string, unknown>, in_admin: inAdmin() });
  },
};

export const applyUpdateTool = keyedTool({
  name: "apply_update",
  title: "Update Vulpes to the latest version",
  description:
    "For a manager, as Settings, Updates' Update: install the latest published version. The updater snapshots the database, restarts on the new build and puts the old one back if it does not come up healthy; anyone editing a page is briefly disconnected and their unsent edits replayed. " +
    "Pass the latest tag describe_updates reports, and confirm repeating it. Connected to Foxden Admin, Library's updates are Admin's (its Products page, describe_updates' in_admin): use this only where a person asked for it here.",
  properties: {
    tag: { type: "string", description: "The version to install: check.latest from describe_updates." },
    confirm: { type: "string", description: "The same tag again, to confirm." },
  },
  required: ["tag", "confirm"],
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  check: (a) => want.str(a, "tag", true) ?? (a.confirm !== a.tag ? "confirm repeats tag, to say you mean to update to it." : null),
  where: async (ctx) => (ctx.user.role !== "admin" ? MANAGERS_ONLY() : personalSpaceOf(ctx)),
  run: async (_ctx, a) => {
    const answer = await applyLibraryUpdate({ tag: a.tag });
    if (answer.status >= 400) return refuse("refused", String(answer.body.error ?? "The update was refused."), {}, { fix: "Read describe_updates again, and send the tag it reports as latest; one-click update needs the updater set up.", who: "operator" });
    return {
      tag: a.tag as string,
      requested: true,
      in_admin: inAdmin(),
      message: "Asked. The updater snapshots the database, rolls the new build, and puts the previous one back if it does not come up healthy. describe_updates shows its progress.",
    };
  },
  fallback: "The update was not requested.",
});

export const updateTools: Tool[] = [describeUpdatesTool, applyUpdateTool];
