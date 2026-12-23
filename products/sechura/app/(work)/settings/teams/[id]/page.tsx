import { SettingsPage } from "@/components/config/SettingsPage";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requirePageActor } from "@/lib/auth/page";
import { isDomainError } from "@/lib/core/errors";
import { withReadSnapshot } from "@/lib/db/tx";
import { addableMembers, getTeam, isTeamAdmin, type TeamMember } from "@/lib/teams/service";
import { Person } from "@/packages/brand/react/Avatar";
import { EmptyState } from "@/packages/brand/react/feedback";
import { RenameInPlace } from "@/components/config/RenameInPlace";
import { renameTeamInPlace } from "../actions";
import { AddMemberForm, ArchiveTeamButton, RemoveMemberButton, RestoreTeamButton } from "../TeamForms";

export const dynamic = "force-dynamic";
export const metadata = { title: "Team" };

const KIND: Record<TeamMember["kind"], string> = { member: "Member", guest: "Guest", agent: "Agent" };

/** Anyone who is neither an admin nor in the team gets not found, as for a team that doesn't exist. */
export default async function TeamPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const actor = await requirePageActor(`/settings/teams/${id}`);
  const admin = isTeamAdmin(actor);
  let data: { team: Awaited<ReturnType<typeof getTeam>>; addable: TeamMember[] };
  try {
    data = await withReadSnapshot(async (tx) => {
      const team = await getTeam(tx, actor, id);
      return { team, addable: admin && !team.archived ? await addableMembers(tx, actor, team.id) : [] };
    });
  } catch (e) {
    if (isDomainError(e) && e.code === "not_found") notFound();
    throw e;
  }
  const { team, addable } = data;
  const editable = admin && actor.channel === "ui" && !team.archived;
  const uses = team.uses;
  return (
    <SettingsPage className="sx-cfg sx-teams" back={{ href: "/settings/teams", label: "Teams" }}
        title={editable ? <RenameInPlace value={team.name} label="Team name" save={renameTeamInPlace.bind(null, team.id)} /> : team.name}
        description={<><span className="sx-team-key">{team.key}</span>{team.archived ? " · archived: nobody counts as in it until it is restored" : ""}</>}
        actions={admin && actor.channel === "ui" ? (team.archived
          ? <RestoreTeamButton id={team.id} name={team.name} />
          : <ArchiveTeamButton id={team.id} name={team.name} uses={(uses?.automations ?? []).map((a) => a.name)} unseen={uses?.unseenAutomations ?? 0} />) : undefined}>
      {admin && actor.channel === "ui" && !actor.recentAuth && (
        <p className="wl-muted">Changing this team asks you to <Link href={`/reauth?next=/settings/teams/${id}`}>confirm it&apos;s you</Link> first.</p>
      )}

      <section className="sx-cfg-section" aria-labelledby="team-members">
        <h2 id="team-members">Members <small>{team.members.length}</small></h2>
        {team.members.length === 0 ? (
          <EmptyState headingLevel={3} title="Nobody in this team yet" hint={editable ? "Add the people work should reach through it." : "A manager adds people to it."} />
        ) : (
          <ul className="sx-team-people" aria-label={`Members of ${team.name}`}>
            {team.members.map((m) => (
              <li key={m.id}>
                <Person name={m.name} detail={[KIND[m.kind], m.email, m.deactivated ? "deactivated" : null].filter(Boolean).join(" · ")} />
                {editable && <RemoveMemberButton id={team.id} principal={m.id} name={m.name} />}
              </li>
            ))}
          </ul>
        )}
        {editable && <AddMemberForm id={team.id} people={addable.map((p) => ({ id: p.id, name: p.name, detail: p.email ?? KIND[p.kind] }))} />}
      </section>

      {uses && (
        <section className="sx-cfg-section" aria-labelledby="team-uses">
          <h2 id="team-uses">Used by</h2>
          {uses.automations.length === 0 && uses.unseenAutomations === 0 && uses.boards.length === 0 ? (
            <EmptyState bare headingLevel={3} title="Nothing names this team yet" hint="No automation, approval step, SLA policy, saved view or field default." />
          ) : (
            <div className="sx-team-uses-grid">
              <div>
                <h3>Automations</h3>
                {uses.automations.length ? (
                  <ul className="sx-team-refs">{uses.automations.map((a) => <li key={a.key}><Link href={`/automations/${a.key}`}>{a.name}</Link> <span className="sx-team-key">{a.key}</span></li>)}</ul>
                ) : uses.unseenAutomations ? null : <p className="wl-muted">None.</p>}
                {uses.unseenAutomations > 0 && (
                  <p className="wl-muted">{uses.unseenAutomations === 1 ? "One more acts" : `${uses.unseenAutomations} more act`} only on boards you can&apos;t see.</p>
                )}
              </div>
              <div>
                <h3>Boards</h3>
                {uses.boards.length ? (
                  <ul className="sx-team-refs">{uses.boards.map((b) => <li key={b.id}><Link href={`/b/${b.key}`}>{b.name}</Link> <span className="wl-muted">{b.via.join(", ")}</span></li>)}</ul>
                ) : <p className="wl-muted">None you can see.</p>}
              </div>
            </div>
          )}
        </section>
      )}

    </SettingsPage>
  );
}
