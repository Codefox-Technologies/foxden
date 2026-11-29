"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast, toastError } from "@/packages/brand/react/toast-store";
import { restoreRoomAction } from "@/app/(app)/rooms/[id]/settings/delete-actions";
import { caught } from "./failed";

/** A deleted room's way back, on the Rooms list's Deleted filter (rooms redesign §8): every link opens again as it was. */
export function RestoreRoom({ roomId, roomName }: { roomId: string; roomName: string }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  return (
    <button
      type="button"
      className="fx-btn fx-btn-sm"
      disabled={busy}
      aria-label={`Restore ${roomName}`}
      onClick={() =>
        start(async () => {
          const done = await caught("Could not restore it", restoreRoomAction(roomId));
          if (!done) return;
          if (done.error) return void toastError("Could not restore it", new Error(done.error));
          toast(`${roomName} is back, and its links open again.`, { tone: "success" });
          router.push(`/rooms/${roomId}`);
        })
      }
    >
      Restore
    </button>
  );
}
