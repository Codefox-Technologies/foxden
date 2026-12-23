import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { DIRECTORY_COPY, isRowLocked, MEMBERSHIP_COPY, STATUS_COPY } from "@codefox/shared/access";
import { requireAdminPageUser, viewerOf } from "@/lib/auth/require";
import { centralDirectoryConfig } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { listPeople } from "@/lib/people/people";
import { settingsInAdmin } from "@/lib/settings/in-admin";
import { AddPeople, PersonActions, RoleForm } from "@/components/people/PeopleForms";
import { LocalTime } from "@/components/LocalTime";
import { StateChip } from "@/components/StateChip";
import { ListBand } from "@/components/shell/ListBand";
import { SettingsFrame } from "@/components/settings/SettingsFrame";
import { Person } from "@/packages/brand/react/Avatar";
import { Chip } from "@/packages/brand/react/controls";
import { Alert } from "@/packages/brand/react/Notice";
import { personHueMap } from "@/packages/brand/react/person-hues";

export const metadata: Metadata = { title: "People" };

/**
 * A manager's page; anyone else is answered as if it were not there. While Foxden Admin manages people, a
 * manager is sent there, after being asked who they are and before anything is read.
 */
export default async function PeopleSettingsPage() {
  const user = await requireAdminPageUser();
  const peopleUrl = settingsInAdmin().people;
  if (peopleUrl) redirect(peopleUrl);
  const people = await listPeople(getDb(), viewerOf(user));
  const directory = centralDirectoryConfig();
  const peopleHues = personHueMap(people.map((p) => ({ id: p.id })));
  const agents = people.filter((p) => p.agent);
  const renderRow = (p: (typeof people)[number]) => (
    <li key={p.id} className="lib-person-row">
        <span className="lib-person-who">
          <Person name={p.name} detail={p.agent ? <>joined <LocalTime at={p.joined} dateOnly /></> : p.status === "invited" ? <>{p.email} · not signed in yet</> : <>{p.email} · joined <LocalTime at={p.joined} dateOnly /></>} hue={peopleHues.get(p.id)} />
          {p.id === user.id && <Chip tone="quiet">{MEMBERSHIP_COPY.selfNote}</Chip>}
          {p.agent && <Chip tone="quiet">Agent</Chip>}
          {p.status === "deactivated" && <StateChip state="attention">{STATUS_COPY[p.status].label}</StateChip>}
          {isRowLocked(people.filter((x) => !x.agent), p.id) && <StateChip state="info">{MEMBERSHIP_COPY.lastAdminRow}</StateChip>}
        </span>
        {!p.agent ? (
          <span className="lib-member-controls">
            <RoleForm userId={p.id} name={p.name} role={p.role} />
            <PersonActions userId={p.id} name={p.name} active={p.status !== "deactivated"} self={p.id === user.id} />
          </span>
        ) : (
          <span className="lib-member-controls">
            <PersonActions userId={p.id} name={p.name} active={p.status !== "deactivated"} agent />
          </span>
        )}
      </li>
  );
  return (
    <SettingsFrame page="people" manage description={MEMBERSHIP_COPY.peopleBlurb}>
      {directory && (
        <Alert tone="info" size="sm" title="People are added in your company's directory" action={<a className="fx-link" href={directory.adminUrl}>{DIRECTORY_COPY.open}</a>}>
          What each person can do in Vulpes is still set here.
        </Alert>
      )}
      <section className="lib-section" aria-label={MEMBERSHIP_COPY.peopleTitle}>
        <div className="lib-card-list">
          <ListBand label={MEMBERSHIP_COPY.peopleTitle} count={people.filter((p) => !p.agent).length} one="person" many="people">
            {!directory && <AddPeople />}
          </ListBand>
          <ul className="lib-people">{people.filter((p) => !p.agent).map(renderRow)}</ul>
        </div>
        {agents.length > 0 && (
          <div className="lib-card-list" style={{ marginTop: "var(--fx-space-6)" }}>
            <ListBand label="AI helpers" count={agents.length} one="AI helper" many="AI helpers" />
            <ul className="lib-people">{agents.map(renderRow)}</ul>
          </div>
        )}
      </section>
    </SettingsFrame>
  );
}
