import { redirect } from "next/navigation";

/** A room's settings are its side panel's Settings. Stored notifications and old links still lead here. */
export default async function RoomSettingsPage({ params }: { params: Promise<{ id: string }> }) {
  redirect(`/rooms/${encodeURIComponent((await params).id)}?panel=settings`);
}
