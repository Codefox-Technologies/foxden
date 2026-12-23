import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { SettingsSection } from "@/components/settings/Section";
import { SettingsFrame } from "@/components/settings/SettingsFrame";
import { memberRows } from "@/lib/access/manage";
import { openInvites } from "@/lib/auth/invite";
import { requireManagerPageUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { settingsInAdmin } from "@/lib/settings/in-admin";
import { settingsPage } from "@/lib/settings/pages";
import { inviteAction, revokeInviteAction, setLevelAction } from "./actions";
import { InviteDialog } from "./InviteForm";
import { InvitesTable } from "./InvitesTable";
import { PeopleTable } from "./PeopleTable";
import { HEAD } from "@/lib/brand/head";

export const metadata: Metadata = { title: "People" };
export const dynamic = "force-dynamic";

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** While Foxden Admin manages people this address leads to Admin's People page, and the actions refuse. */
export default async function PeoplePage() {
  const user = await requireManagerPageUser();
  const inAdmin = settingsInAdmin().people;
  if (inAdmin) redirect(inAdmin);
  const db = getDb();
  const [rows, invites] = await Promise.all([memberRows(db, user.id), openInvites(db)]);
  const people = rows.map((r) => ({ ...r, joined: r.joined.toISOString() }));
  const page = settingsPage("people");
  const agents = people.filter((p) => p.agent).length;
  return (
    <SettingsFrame user={user} current="people" actions={<InviteDialog action={inviteAction} note={`${HEAD.name} sends no email: you pass the link on.`} />}>
      <SettingsSection
        titleHidden title={page.label}
        description={`${count(people.length - agents, "person", "people")}${agents ? ` and ${count(agents, "agent", "agents")}` : ""}`}
      >
        <PeopleTable people={people} setLevel={setLevelAction} />
      </SettingsSection>
      {invites.length ? (
        <SettingsSection title="Pending invitations">
          <InvitesTable invites={invites.map((i) => ({ id: i.id, email: i.email, role: i.role, expiresAt: i.expiresAt.toISOString() }))} revoke={revokeInviteAction} />
        </SettingsSection>
      ) : null}
    </SettingsFrame>
  );
}
