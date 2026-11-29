"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { useConfirm } from "@/packages/brand/react/Dialog";
import { toast, toastError } from "@/packages/brand/react/toast-store";
import { TrashIcon } from "@/components/icons";
import { deleteRoomAction, restoreRoomAction } from "@/app/(app)/rooms/[id]/settings/delete-actions";
import { caught } from "./failed";

const names = (people: readonly string[]) => (people.length <= 1 ? (people[0] ?? "") : `${people.slice(0, -1).join(", ")} and ${people.at(-1)}`);

/**
 * Delete room (rooms redesign §8): softly. The confirm names what stops (every link answers as an unknown one)
 * and what stays (its visits, its history), and the toast that follows offers Undo (G1). There is no hard delete.
 */
export function useDeleteRoom({ roomId, roomName, people, visits }: { roomId: string; roomName: string; people: string[]; visits: number }) {
  const confirm = useConfirm();
  const router = useRouter();
  const [busy, start] = useTransition();
  const stops = people.length ? `${names(people.map((p) => `${p}'s`))} ${people.length === 1 ? "link shows" : "links show"} not found from now on` : "Its links show not found from now on";
  const stays = visits ? `; ${visits === 1 ? "1 visit stays" : `${visits} visits stay`} on record` : "";
  // Asked before the transition: a confirm opened inside one would wait for it to end.
  const remove = async () => {
    if (!(await confirm({ title: `Delete ${roomName}?`, message: `${stops}${stays}${stays ? ", and so does what the room recorded" : ""}. You can undo it straight after.`, confirmLabel: "Delete room", tone: "danger" }))) return;
    start(async () => {
      const done = await caught("The room was not deleted", deleteRoomAction(roomId));
      if (!done) return;
      if (done.error) return void toastError("The room was not deleted", new Error(done.error));
      router.push("/rooms");
      toast(`${roomName} is deleted.`, {
        tone: "success",
        action: {
          label: "Undo",
          onClick: () =>
            void caught("Could not undo it", restoreRoomAction(roomId)).then((r) => {
              if (!r) return;
              if (r.error) toastError("Could not undo it", new Error(r.error));
              else {
                toast(`${roomName} is back.`, { tone: "success" });
                router.push(`/rooms/${roomId}`);
              }
            }),
        },
      });
    });
  };
  return { remove, busy };
}

/** Delete room as a button, in the room's settings; the bar's menu asks the same way. */
export function DeleteRoom(props: { roomId: string; roomName: string; people: string[]; visits: number }) {
  const { remove, busy } = useDeleteRoom(props);
  return (
    <button type="button" className="fx-btn fx-btn-danger" disabled={busy} onClick={remove}>
      <TrashIcon />
      <span>Delete room</span>
    </button>
  );
}
