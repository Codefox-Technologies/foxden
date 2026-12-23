import { sql } from "drizzle-orm";
import { capabilitiesOf } from "@/lib/access/capabilities";
import { EmptyState } from "@/packages/brand/react/feedback";
import { PageHead } from "@/components/shell/PageHead";
import { requirePageActor } from "@/lib/auth/page";
import { listClientAccounts } from "@/lib/clients/accounts";
import { startsAtOnce } from "@/lib/core/projects/start";
import { one, rows, withReadSnapshot } from "@/lib/db/tx";
import { workspaceName } from "@/lib/in-admin";
import { ProjectSheet } from "./ProjectSheet";

export const dynamic = "force-dynamic";
export const metadata = { title: "New project" };

export default async function NewProjectPage() {
  const actor = await requirePageActor("/projects/new");
  const caps = capabilitiesOf(actor);
  const applies = startsAtOnce(actor);
  if (actor.channel !== "ui" || !caps.has("config.propose")) {
    return (
      <div className="wl-page">
        <PageHead title="New project" />
        <EmptyState title="You can't start a project" hint="Ask a manager to start it and add you." />
      </div>
    );
  }
  const ws = actor.principal.workspaceId;
  const { people, clients, workspace } = await withReadSnapshot(async (tx) => ({
    people: await rows<{ id: string; name: string; email: string }>(tx, sql`
      SELECT id, name, email FROM principal WHERE workspace_id = ${ws} AND kind = 'member' AND deactivated_at IS NULL ORDER BY lower(name), id`),
    // Setting a board's client is a manager's (a new board has no owner of its own yet).
    clients: caps.has("config.approve") ? (await listClientAccounts(tx, actor)).map((c) => ({ key: c.key, name: c.name })) : [],
    workspace: (await one<{ name: string }>(tx, sql`SELECT name FROM workspace WHERE id = ${ws}`))?.name,
  }));
  return (
    <div className="wl-page">
      <PageHead title="New project" />
      <ProjectSheet me={actor.principal.id} applies={applies} people={people} clients={clients} workspace={workspace ? workspaceName(workspace) : "the workspace"} />
    </div>
  );
}
