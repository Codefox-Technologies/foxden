import { sql } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import { capabilitiesOf } from "@/lib/access/capabilities";
import { typeLabels } from "@/lib/changesets/model";
import { describeConfiguration } from "@/lib/changesets/proposals";
import { one, withReadSnapshot } from "@/lib/db/tx";
import { workspaceName } from "@/lib/in-admin";
import { featuredTemplates } from "@/templates/catalog";

export async function newBoardProps(actor: Actor) {
  const [{ model }, ws] = await Promise.all([
    describeConfiguration(actor),
    withReadSnapshot((tx) => one<{ name: string }>(tx, sql`SELECT name FROM workspace WHERE id = ${actor.principal.workspaceId}`)),
  ]);
  return {
    types: model.types.filter((t) => !t.archived).map((t) => ({ key: t.key, name: typeLabels(model)(t.key) })),
    boardKeys: model.boards.map((b) => b.key),
    applies: capabilitiesOf(actor).has("config.approve"),
    workspace: ws?.name ? workspaceName(ws.name) : undefined,
    templates: featuredTemplates(4).map((t) => ({ key: t.key, name: t.name, colour: t.look.colour, icon: t.look.icon })),
  };
}
