import { formatDate } from "@codefox/shared/format/index.ts";
import { SettingsPage } from "@/components/config/SettingsPage";
import { requirePageActor } from "@/lib/auth/page";
import { accountFace, workspaceAdminUrl, workspaceProfile } from "@/lib/in-admin";
import { loadWorkspacePage } from "@/lib/ui/workspace-config";
import { getAiStatus } from "@/lib/ai/status";
import { BoardOwner } from "@/components/views/configure/BoardOwner";
import { loadAccessScope } from "@/lib/access/boards";
import { boardsWithoutOwner } from "@/lib/core/schema/commands";
import { withReadSnapshot } from "@/lib/db/tx";
import { peopleDirectory } from "@/lib/ui/directory";
import { List, ListItem } from "@/packages/brand/react/List";
import { AiSettings } from "./AiSettings";
import { Calendars } from "./Calendars";
import { RestoreBoard } from "./RestoreBoard";
import { WorkspaceSettingsForm } from "./WorkspaceSettingsForm";

export const dynamic = "force-dynamic";
export const metadata = { title: "Workspace" };

function timezones(current: string): string[] {
  let list: string[] = [];
  try { list = Intl.supportedValuesOf("timeZone"); } catch { /* an old runtime: the current one only */ }
  return list.includes(current) ? list : [current, ...list];
}

function currencies(current: string): Array<{ code: string; name: string }> {
  let codes: string[] = [];
  try { codes = Intl.supportedValuesOf("currency"); } catch { /* the current one only */ }
  if (!codes.includes(current)) codes = [current, ...codes];
  const names = new Intl.DisplayNames(["en-GB"], { type: "currency" });
  return codes.map((code) => ({ code, name: names.of(code) ?? code }));
}

/**
 * While Foxden Admin is connected the company's name is Admin's and draws no field here. The stored name stays
 * underneath for an install that runs alone again.
 */
export default async function WorkspaceSettingsPage() {
  const actor = await requirePageActor("/settings/workspace");
  const data = await loadWorkspacePage(actor);
  const ai = actor.principal.role === "admin" ? await getAiStatus(actor) : null;
  const { archived, ownerless } = await withReadSnapshot(async (tx) => {
    const boards = await boardsWithoutOwner(tx, actor);
    const scope = await loadAccessScope(tx, actor);
    return {
      ownerless: { boards, people: boards.length ? await peopleDirectory(tx, actor) : [] },
      archived: [...scope.boards.values()].filter((b) => b.archivedAt && scope.grants.has(b.id)).sort((a, b) => a.name.localeCompare(b.name, "en-GB")),
    };
  });
  const adminUrl = workspaceAdminUrl();
  const nameInAdmin = adminUrl ? {
    name: (await workspaceProfile())?.name ?? data.settings.name,
    href: (await accountFace(actor.principal.email ?? "", actor.principal.name)).owner === true ? adminUrl : null,
  } : null;
  return (
    <SettingsPage className="sx-cfg sx-settings sx-ws" title="Workspace"
        description={data.instant
          ? "What everyone here shares. A change applies as you make it."
          : data.canPropose ? "What everyone here shares. A change you make goes to a manager to approve." : "What everyone here shares."}>
      <WorkspaceSettingsForm data={data} nameInAdmin={nameInAdmin} timezones={timezones(data.settings.timezone)} currencies={currencies(data.settings.currency)} />
      <Calendars actor={actor} zone={data.settings.timezone} />
      {ownerless.boards.length > 0 && (
        <section className="sx-cfg-section" aria-labelledby="ws-ownerless">
          <h2 id="ws-ownerless">Boards without an owner</h2>
          <p className="sx-section-note">Their owner has left or is now a guest. Name a new one, who decides who can see the board and who is on it.</p>
          <List label="Boards without an owner">
            {ownerless.boards.map((b) => <ListItem key={b.id} title={b.name} trail={<BoardOwner board={b} people={ownerless.people} />} />)}
          </List>
        </section>
      )}
      {archived.length > 0 && (
        <section className="sx-cfg-section" aria-labelledby="ws-archived">
          <h2 id="ws-archived">Archived boards</h2>
          <p className="sx-section-note">Their records are kept. A restored board comes back as it was, and its automations carry on from then.</p>
          <List label="Archived boards">
            {archived.map((b) => <ListItem key={b.id} title={b.name} meta={`Archived ${formatDate(b.archivedAt!)}`}
              trail={data.canPropose ? <RestoreBoard board={{ key: b.key, name: b.name }} instant={b.ownerId === actor.principal.id || (data.instant && b.visibility !== "private")} /> : undefined} />)}
          </List>
        </section>
      )}
      {ai && <AiSettings initial={ai} recentAuth={actor.recentAuth} />}
    </SettingsPage>
  );
}
