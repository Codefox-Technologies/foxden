import type { ReactNode } from "react";
import { formatDate } from "@codefox/shared/format";
import { email as mailConfig } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { publishBlocked } from "@/lib/rooms/ready";
import { openJoinsOf } from "@/lib/rooms/open-link-limit";
import { accessOf, deletionSummary } from "@/lib/rooms/rooms";
import { roomClosed } from "@/lib/rooms/visitor";
import { PreparedNote, PublishRoom } from "@/components/rooms/PreparedRoom";
import { PublishRoomDialog } from "@/components/rooms/PublishRoomDialog";
import { RoomBar } from "@/components/rooms/editor/RoomBar";
import { RoomSideProvider } from "@/components/rooms/editor/RoomWork";
import e from "@/components/rooms/editor/editor.module.css";
import { barState, roomActivityOf, roomGate, roomQuestions, roomReady } from "./data";
import { preparedData } from "./prepared";
import { loadRoom } from "./room";
import { shareData } from "./share";

/**
 * A room's screens under its one bar: the room itself, built where it is seen
 * (page.tsx), and its full activity report. The bar carries the room's name and state, Preview, and the one filled
 * action: Publish while it is a draft (an agent's held room is published by its own dialog), then who can open it
 * with Copy link or Add people. Someone who may only see the room gets the bar's name and state alone.
 */
export default async function RoomLayout({ params, children }: { params: Promise<{ id: string }>; children: ReactNode }) {
  const { id } = await params;
  const { room, viewer, manage, user } = await loadRoom(id);
  const db = getDb();
  const now = new Date();
  const [ready, activity, gate, questions, prepared] = await Promise.all([roomReady(id), roomActivityOf(id), roomGate(id), roomQuestions(id), preparedData(room, user.name)]);
  const state = barState(ready.state);
  const access = accessOf(room);
  const waiting = state === "draft" ? 0 : gate.waiting.filter((w) => manage || w.mine).length + (manage ? questions.length : 0);
  const share = manage && !prepared && state !== "published" ? await shareData(room, viewer) : null;
  const people = activity?.people.filter((p) => !p.revoked) ?? [];
  const publish = !manage ? null : prepared ? (
    <PublishRoom roomId={room.id} roomName={room.name} people={prepared.people} contents={prepared.contents} mail={prepared.mail} />
  ) : state !== "published" ? (
    <PublishRoomDialog facts={{ roomId: room.id, access, mail: mailConfig() !== null, allowed: room.allowedDomains, openJoins: openJoinsOf(room) }} roomName={room.name} contents={share?.ownerContents ?? ""} blocked={publishBlocked(ready.checks)} again={roomClosed(room, now)} warnings={gate.steps.flatMap((s) => (s.warning ? [`${s.title}: ${s.warning}`] : []))} />
  ) : null;
  return (
    <RoomSideProvider roomId={room.id} roomName={room.name}>
      <div className={e.room}>
        <RoomBar
          roomId={room.id}
          roomName={room.name}
          state={prepared ? "draft" : state}
          manage={manage}
          access={access}
          allowed={room.allowedDomains}
          opened={activity ? { people: people.length, opened: people.filter((p) => p.visits > 0 || p.seconds > 0).length } : null}
          waiting={waiting}
          publish={publish}
          deletion={manage ? await deletionSummary(db, viewer, room.id) : null}
          closes={room.expiresAt ? formatDate(room.expiresAt) : null}
        />
        {prepared && (
          <div className={e.notice}>
            <PreparedNote by={prepared.by} as={prepared.as} manage={manage} opens={room.preparedAccess} />
          </div>
        )}
        {children}
      </div>
    </RoomSideProvider>
  );
}
