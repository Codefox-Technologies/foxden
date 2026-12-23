import { SettingsPage } from "@/components/config/SettingsPage";
import Link from "next/link";
import { redirect } from "next/navigation";
import { enumParam, hrefWith, textParam } from "@codefox/shared/list/params.ts";
import { requirePageActor } from "@/lib/auth/page";
import { isDomainError } from "@/lib/core/errors";
import { withReadSnapshot } from "@/lib/db/tx";
import { isTeamAdmin, listTeams, TEAM_STATUSES, type TeamQuery } from "@/lib/teams/service";
import { AvatarStack } from "@/packages/brand/react/Avatar";
import { EmptyState } from "@/packages/brand/react/feedback";
import { FilterMenu, type FilterFacet } from "@/packages/brand/react/Filter";
import { RoleBundles } from "./RoleBundles";
import { CreateTeamForm } from "./TeamForms";

export const dynamic = "force-dynamic";
export const metadata = { title: "Teams" };

const PATH = "/settings/teams";
const FACETS: FilterFacet[] = [
  { name: "status", label: "Status", anyLabel: null, options: [{ value: "active", label: "Active" }, { value: "archived", label: "Archived" }] },
];

/** An admin sees every team; anyone else sees the teams they are in. */
export default async function TeamsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const actor = await requirePageActor(PATH);
  const sp = await searchParams;
  const admin = isTeamAdmin(actor);
  const query: TeamQuery = { q: textParam(sp.q), status: enumParam(sp.status, TEAM_STATUSES) };
  const cursor = textParam(sp.cursor) ?? null;
  let page: Awaited<ReturnType<typeof listTeams>>;
  try {
    page = await withReadSnapshot((tx) => listTeams(tx, actor, { ...query, cursor }));
  } catch (e) {
    if (isDomainError(e) && e.code === "validation") redirect(hrefWith(PATH, { ...query }));
    throw e;
  }
  const filtered = !!query.q || query.status === "archived";
  return (
    <SettingsPage className="sx-cfg sx-teams" title="Teams"
        description={admin
          ? "The groups work is routed to: automations assign and notify a team, approval steps name one, and a template's roles map onto teams when it is installed."
          : "The teams you are in. A manager adds people to teams and says what each one is for."}>

      {admin && !actor.recentAuth && (
        <p className="wl-muted">Changing teams asks you to <Link href="/reauth?next=/settings/teams">confirm it&apos;s you</Link> first.</p>
      )}
      {admin && (
        <section className="sx-cfg-section fx-card sx-team-new" aria-labelledby="team-new">
          <h2 id="team-new">New team</h2>
          <CreateTeamForm />
        </section>
      )}

      <section className="sx-cfg-section" aria-labelledby="team-list">
        <h2 id="team-list">{admin ? (query.status === "archived" ? "Archived teams" : "Teams") : "Your teams"}</h2>
        {admin && (
          <form method="get" action={PATH} className="sx-team-bar" role="search">
            <input className="fx-input" type="search" name="q" defaultValue={query.q ?? ""} placeholder="Search names and keys" aria-label="Search teams" data-fx-search />
            <FilterMenu facets={FACETS} defaultValue={{ status: query.status ?? "" }} submitOnChange />
            <button className="fx-btn fx-btn-sm" type="submit">Search</button>
          </form>
        )}
        {page.rows.length === 0 ? (
          <EmptyState headingLevel={3} filtered={filtered}
            title={filtered ? "No team matches" : admin ? "No teams yet" : "You aren't in a team"}
            hint={filtered ? "Clear the search or the filter." : admin ? "Create the first above: a template's roles need one each." : "A manager adds you to the teams you work in."} />
        ) : (
          <div className="fx-table-wrap">
            <table className="fx-table fx-table-stack" aria-label="Teams">
              <thead>
                <tr>
                  <th scope="col">Team</th>
                  <th scope="col">Members</th>
                  {admin && <th scope="col">Used by</th>}
                </tr>
              </thead>
              <tbody>
                {page.rows.map((t) => {
                  const active = t.members.filter((m) => !m.deactivated);
                  // Counted with the ones acting only on boards the admin can't read, which are never named.
                  const autos = t.uses ? t.uses.automations.length + t.uses.unseenAutomations : 0;
                  return (
                    <tr key={t.id}>
                      <td className="fx-cell-primary">
                        <Link href={`${PATH}/${t.id}`} className="sx-team-name">{t.name}</Link>
                        <span className="sx-team-key">{t.key}</span>
                        {t.archived && <span className="fx-chip fx-chip-quiet">Archived</span>}
                        {t.mine && admin && <span className="wl-muted"> You&apos;re in it</span>}
                      </td>
                      <td>
                        {active.length ? (
                          <span className="sx-team-members"><AvatarStack people={active} max={5} size="xs" /><span className="wl-muted">{active.length} {active.length === 1 ? "person" : "people"}</span></span>
                        ) : <span className="wl-muted">Nobody yet</span>}
                      </td>
                      {admin && (
                        <td>
                          {t.uses && (autos || t.uses.boards.length) ? (
                            <span className="sx-team-uses">
                              {autos > 0 && <span className="fx-chip">{autos} automation{autos === 1 ? "" : "s"}</span>}
                              {t.uses.boards.length > 0 && <span className="fx-chip">{t.uses.boards.length} board{t.uses.boards.length === 1 ? "" : "s"}</span>}
                            </span>
                          ) : <span className="wl-muted">Nothing yet</span>}
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <nav className="wl-row" aria-label="Pages">
          {cursor && <Link className="fx-btn fx-btn-ghost fx-btn-sm" href={hrefWith(PATH, { ...query })}>First page</Link>}
          <span className="wl-spacer" />
          {page.nextCursor && <Link className="fx-btn fx-btn-sm" href={hrefWith(PATH, { ...query, cursor: page.nextCursor })}>Next page</Link>}
        </nav>
      </section>
      {admin && <RoleBundles actor={actor} />}
    </SettingsPage>
  );
}
