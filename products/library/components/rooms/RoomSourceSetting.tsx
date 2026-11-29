import { getDb } from "@/lib/db/client";
import { roomsMayShow } from "@/lib/rooms/rooms";
import { SettingsCard } from "@/components/settings/SettingsCard";
import { SpaceSwitch } from "@/components/spaces/SpaceSwitch";

/**
 * A space's "rooms may show its pages" (open question 3, ruled: design §11.1): its managers' switch, on
 * its settings. A room in this space always shows its pages; with the switch on, rooms made in other
 * spaces may show them too, always as pinned versions, never copies (shared house documents, say).
 */
export async function RoomSourceSetting({ spaceId, organisationId, manage }: { spaceId: string; organisationId: string; manage: boolean }) {
  const on = await roomsMayShow(getDb(), organisationId, spaceId);
  return (
    <SettingsCard id="space-rooms" title="Rooms" subtitle="A room made in this space can always show its pages.">
      {manage ? (
        <SpaceSwitch
          setting="rooms"
          spaceId={spaceId}
          on={on}
          label="Let rooms in other spaces show its pages"
          description="For pages many rooms share, such as house documents. Each room shows the version its owner picks, never a copy."
          failed="Could not change which rooms show its pages."
        />
      ) : (
        <p>{on ? "Rooms in other spaces may show this space's pages." : "Only rooms made in this space show its pages."}</p>
      )}
    </SettingsCard>
  );
}
