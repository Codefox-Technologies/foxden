import { redirect } from "next/navigation";
import { requireAdminPageUser } from "@/lib/auth/require";

/** Room presets became Settings, Room types: the old address leads a manager there. */
export default async function RoomPresetsPage() {
  await requireAdminPageUser();
  redirect("/settings/room-types");
}
