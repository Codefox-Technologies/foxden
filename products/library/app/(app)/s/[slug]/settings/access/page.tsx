import type { Metadata } from "next";
import { RoomSourceSetting } from "@/components/rooms/RoomSourceSetting";
import { WHO_CAN_OPEN } from "@/components/spaces/access-words";
import { CollaborationForm } from "@/components/spaces/CollaborationForm";
import { COLLABORATION_SAYS } from "@/components/spaces/collaboration-words";
import { SettingsCard } from "@/components/settings/SettingsCard";
import { MANAGERS_ONLY, SAVES_AT_ONCE, SpaceSettingsFrame } from "@/components/spaces/SpaceSettingsFrame";
import { VisibilityForm } from "@/components/spaces/SpaceSettingsForms";
import { SpaceSwitch } from "@/components/spaces/SpaceSwitch";
import { getDb } from "@/lib/db/client";
import { outsideSharingAllowed } from "@/lib/shares/write";
import { COLLABORATION_DEFAULTS, spaceCollaboration } from "@/lib/spaces/collaboration";
import { settingsSpace } from "../load";
import { mirrorGuard } from "../mirror-guard";

export const metadata: Metadata = { title: "Who can open it" };

/**
 * Who reaches a space's pages: its rung on the ladder, whether its editors may share a page outside the organisation
 * (§8.4, which a personal space's owner manages too), who comments and suggests, and whether rooms
 * in other spaces may show its pages. A choice or a switch saves the moment it is changed.
 */
export default async function SpaceAccessPage({ params }: { params: Promise<{ slug: string }> }) {
  const { user, viewer, space, manages, mirrored } = await settingsSpace(params, "access");
  const outside = await outsideSharingAllowed(getDb(), space.id);
  const collaboration = (await spaceCollaboration(getDb(), space.id)) ?? COLLABORATION_DEFAULTS;
  const guard = await mirrorGuard(viewer, space, manages);
  return (
    <SpaceSettingsFrame space={space} tab="access" userId={user.id} description={manages ? `Who can open ${space.name}, and how far its pages travel. ${SAVES_AT_ONCE}` : `Who can open ${space.name}, and how far its pages travel. ${MANAGERS_ONLY}`}>
      <SettingsCard id="space-visibility" title="Who can open it" subtitle={manages ? "People added on the People tab can always open it." : undefined}>
        {manages ? (
          guard(<VisibilityForm spaceId={space.id} visibility={space.visibility} />)
        ) : (
          // One sentence says it: the ladder's own word for the rung ("Everyone") only said the same thing first.
          <p>{WHO_CAN_OPEN[space.visibility]}</p>
        )}
      </SettingsCard>
      {!mirrored && (
        <SettingsCard id="space-sharing" title="Sharing outside" subtitle="Whether a page here can be sent to someone who is not a colleague.">
          {space.right === "manage" ? (
            <SpaceSwitch
              setting="outside"
              spaceId={space.id}
              on={outside}
              label="Let its editors share pages outside the organisation"
              description="By email or by a link, one version of a page at a time. Switching it off stops nothing already shared."
              failed="Could not change sharing outside."
            />
          ) : (
            <p>{outside ? "Its editors can share a page outside the organisation, by email or by link." : "Its editors share pages with colleagues only. The people managing it can allow sharing outside the organisation."}</p>
          )}
        </SettingsCard>
      )}
      {space.kind !== "personal" && (
        <SettingsCard id="space-together" title="Comments and suggestions" subtitle="Who joins in on its pages, and who is asked to look at a suggested change." flush={manages}>
          {manages ? <CollaborationForm spaceId={space.id} settings={collaboration} /> : <div className="lib-stack lib-setting-body">{COLLABORATION_SAYS(collaboration).map((line) => <p key={line}>{line}</p>)}</div>}
        </SettingsCard>
      )}
      <RoomSourceSetting spaceId={space.id} organisationId={user.organisationId} manage={space.right === "manage"} />
    </SpaceSettingsFrame>
  );
}
