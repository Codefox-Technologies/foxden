import { isPathActive } from "@/packages/brand/react/Rail";
import { BriefcaseIcon } from "@/components/icons";
import { roomsEnabled } from "@/lib/rooms/enabled";

/** The rail's Rooms row (§11), none while rooms are off (lib/rooms/enabled.ts). LibraryShell puts it above Settings. */
export function roomsRows(pathname: string) {
  return roomsEnabled() ? [{ href: "/rooms", label: "Rooms", icon: <BriefcaseIcon />, active: isPathActive(pathname, "/rooms") }] : [];
}
