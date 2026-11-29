import { redirect } from "next/navigation";

/** The steps before locked pages open are in the side panel's Share; people asking to be let in are in Activity. Stored notifications and old links still lead here. */
export default async function RoomGatePage({ params }: { params: Promise<{ id: string }> }) {
  redirect(`/rooms/${encodeURIComponent((await params).id)}?panel=activity`);
}
