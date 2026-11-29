import type { Metadata } from "next";
import { isLastHumanManager, SPACE_MEMBERSHIP_COPY, SPACE_RIGHT_COPY, STATUS_COPY } from "@codefox/shared/access";
import { StateChip } from "@/components/StateChip";
import { SettingsCard } from "@/components/settings/SettingsCard";
import { SpaceSettingsFrame } from "@/components/spaces/SpaceSettingsFrame";
import { AddMemberForm, MemberRightForm } from "@/components/spaces/SpaceSettingsForms";
import { AccessRequests } from "@/components/spaces/AccessRequests";
import { accessRequestRows, pendingAccessRequests } from "@/lib/spaces/access-request";
import { getDb } from "@/lib/db/client";
import { listMembers } from "@/lib/spaces/write";
import { Person } from "@/packages/brand/react/Avatar";
import { Chip } from "@/packages/brand/react/controls";
import { personHueMap } from "@/packages/brand/react/person-hues";
import { settingsSpace } from "../load";
import { mirrorGuard } from "../mirror-guard";

export const metadata: Metadata = { title: "People" };

/**
 * A space's people and what each can do (§8). Everyone who reads the space sees who is in it; its managers add
 * someone, change a right (choosing saves) and remove them. A personal space is its owner's alone.
 */
export default async function SpacePeoplePage({ params }: { params: Promise<{ slug: string }> }) {
  const { user, viewer, space, manages } = await settingsSpace(params, "people");
  const members = (await listMembers(getDb(), viewer, space.id)) ?? [];
  // Who asked to edit here and waits for an answer: where the request's notice leads, so it is answered here.
  const requests = manages ? await pendingAccessRequests(getDb(), viewer, { spaceId: space.id }) : [];
  const guard = await mirrorGuard(viewer, space, manages);
  const hues = personHueMap(members.map((x) => ({ id: x.id })));
  return (
    <SpaceSettingsFrame space={space} tab="people" userId={user.id} description={manages ? `Who is in ${space.name}, and what each of them can do.` : `Who is in ${space.name}. Only the people managing it change this.`}>
      {requests.length > 0 && (
        <SettingsCard id="space-requests" title="Asking to edit" subtitle={`${requests.length === 1 ? "Someone who can read" : `${requests.length} people who can read`} ${space.name} asked to edit it.`} flush>
          <AccessRequests requests={accessRequestRows(requests)} />
        </SettingsCard>
      )}
      <SettingsCard id="space-members" title="People" subtitle={space.visibility === "org" ? "Everyone in the organisation can read this space. The people here can do more." : "The people who can open this space, and what each can do."} flush>
          <ul className="lib-people">
            {members.map((m) => (
              <li key={m.id} className="lib-person-row">
                <span className="lib-person-who">
                  <Person name={m.name} detail={m.email} hue={hues.get(m.id)} />
                  {m.id === user.id && <Chip tone="quiet">You</Chip>}
                  {m.agent && <Chip tone="quiet">Agent</Chip>}
                  {m.status !== "active" && <StateChip state="attention">{STATUS_COPY[m.status].chip}</StateChip>}
                  {isLastHumanManager(members, m.id) && <StateChip state="info">{SPACE_MEMBERSHIP_COPY.lastHumanManagerRow}</StateChip>}
                </span>
                {manages ? (
                  <MemberRightForm spaceId={space.id} spaceName={space.name} visibility={space.visibility} userId={m.id} name={m.name} right={m.right} locked={isLastHumanManager(members, m.id)} />
                ) : (
                  <span className="lib-row-meta">{SPACE_RIGHT_COPY[m.right].label}</span>
                )}
              </li>
            ))}
          </ul>
      </SettingsCard>
      {manages && (
        <SettingsCard id="space-add-member" title="Add someone" subtitle={<span id="add-member-hint">A colleague&apos;s email address, and what they can do here.</span>}>
          {guard(<AddMemberForm spaceId={space.id} />)}
        </SettingsCard>
      )}
    </SpaceSettingsFrame>
  );
}
