import { redirect } from "next/navigation";

/** The room's people are in its side panel's Share. Stored notifications and old links still lead here. */
export default async function RoomInviteesPage({ params }: { params: Promise<{ id: string }> }) {
  redirect(`/rooms/${encodeURIComponent((await params).id)}?panel=share`);
}
