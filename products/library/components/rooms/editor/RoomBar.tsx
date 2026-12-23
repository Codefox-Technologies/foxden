"use client";

import Link from "next/link";
import { useTransition, type ReactNode } from "react";
import { IconButton } from "@/packages/brand/react/controls";
import { useConfirm } from "@/packages/brand/react/Dialog";
import { Icon } from "@/packages/brand/react/icons";
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "@/packages/brand/react/Popover";
import { toast, toastError } from "@/packages/brand/react/toast-store";
import { caught } from "../failed";
import { MoreIcon } from "@/components/icons";
import { StateChip } from "@/components/StateChip";
import type { RoomAccessMode } from "@/lib/rooms/rooms";
import { roomLinkAgainAction, unpublishRoomAction } from "@/app/(app)/rooms/[id]/publish-actions";
import { useDeleteRoom } from "../DeleteRoom";
import { copyRoomLink } from "../WhoCanOpen";
import { useRoomSide } from "./RoomWork";
import e from "./editor.module.css";

/**
 * Publish is passed in: a person's room and an agent's are published by different dialogs. Someone who may
 * only see the room gets the name and state.
 */
export interface RoomBarProps {
  roomId: string;
  roomName: string;
  state: "draft" | "published" | "closed";
  manage: boolean;
  access: RoomAccessMode;
  allowed: string[];
  /** People who have it, and how many of them opened it; null until it is published. */
  opened: { people: number; opened: number } | null;
  waiting: number;
  publish: ReactNode;
  deletion: { people: string[]; visits: number } | null;
  /** The day a published room closes, written as people read it, or null for none. */
  closes?: string | null;
}

const STATE = { draft: { word: "Draft", tone: "quiet" }, published: { word: "Published", tone: "success" }, closed: { word: "Closed", tone: "quiet" } } as const;

const accessWords = (access: RoomAccessMode, allowed: string[]) => (access === "open" ? "Anyone with the link" : access === "domain" ? `Anyone at ${allowed[0] ?? "one company"}${allowed.length > 1 ? ` and ${allowed.length - 1} more` : ""}` : "Only people you name");

export function RoomBar({ roomId, roomName, state, manage, access, allowed, opened, waiting, publish, deletion, closes = null }: RoomBarProps) {
  const side = useRoomSide();
  const confirm = useConfirm();
  const [busy, start] = useTransition();
  const { remove } = useDeleteRoom({ roomId, roomName, people: deletion?.people ?? [], visits: deletion?.visits ?? 0 });
  const copy = () =>
    start(async () => {
      const got = await caught("The link was not copied", roomLinkAgainAction(roomId));
      if (!got) return;
      if (!got.ok || !got.link) return void toastError("The link was not copied", new Error(got.ok ? "This room has no link." : got.error));
      await copyRoomLink(got.link, access);
    });
  const unpublish = async () => {
    if (!(await confirm({ title: "Unpublish this room?", message: "Every link to it says the room has closed, at once. Nothing is lost: publish it again and each link opens as it did.", confirmLabel: "Unpublish" }))) return;
    start(async () => {
      const done = await caught("The room was not unpublished", unpublishRoomAction(roomId));
      if (!done) return;
      if (done.error) return void toastError("The room was not unpublished", new Error(done.error));
      toast(done.notice ?? "Unpublished.", { tone: "success" });
    });
  };
  const s = STATE[state];
  return (
    <header className={e.bar} aria-label="This room">
      <div className={e.barLead}>
        <Link className={`fx-btn fx-btn-ghost fx-btn-sm ${e.barBack}`} href="/rooms">
          <Icon name="chevron-left" />
          <span>Rooms</span>
        </Link>
        <h1 className={e.barName} title={roomName}>
          {roomName}
        </h1>
        <StateChip state={s.tone} data-room-state={state}>
          {s.word}
        </StateChip>
        {state === "published" && closes && <span className={`fx-hint ${e.barFact}`}>Closes {closes}</span>}
      </div>
      <div className={e.barActions}>
        {waiting > 0 && (
          <button type="button" className={`fx-btn fx-btn-sm ${e.barWaiting}`} onClick={() => side?.show("activity")}>
            <Icon name="bell" />
            <span>{waiting === 1 ? "1 waiting on you" : `${waiting} waiting on you`}</span>
          </button>
        )}
        {opened && opened.opened > 0 && (
          <button type="button" className={`fx-btn fx-btn-ghost fx-btn-sm ${e.barFact}`} onClick={() => side?.show("activity")}>
            {opened.people > opened.opened ? `Opened by ${opened.opened} of ${opened.people}` : opened.opened === 1 ? "Opened by 1 person" : `Opened by ${opened.opened} people`}
          </button>
        )}
        {manage && (
          <>
            <a className="fx-btn" href={`/rooms/${roomId}/preview`} target="_blank" rel="noopener">
              <Icon name="eye" />
              <span>Preview</span>
              <span className="fx-sr-only"> what a visitor sees, in a new tab; nothing there is recorded</span>
            </a>
            {state === "published" ? (
              <>
                <button type="button" className={`fx-btn ${e.barAccess}`} onClick={() => side?.show("share")}>
                  <Icon name={access === "named" ? "users" : "globe"} />
                  <span>{accessWords(access, allowed)}</span>
                  <span className="fx-sr-only"> can open it. Change who can open it</span>
                </button>
                {access === "named" ? (
                  <button type="button" className="fx-btn fx-btn-primary" onClick={() => side?.askAddPeople()}>
                    <Icon name="user-plus" />
                    <span>Add people</span>
                  </button>
                ) : (
                  <button type="button" className="fx-btn fx-btn-primary" disabled={busy} onClick={copy}>
                    <Icon name="link" />
                    <span>Copy link</span>
                  </button>
                )}
              </>
            ) : (
              publish
            )}
            <Menu>
              <MenuTrigger asChild>
                <IconButton aria-label="More for this room">
                  <MoreIcon />
                </IconButton>
              </MenuTrigger>
              <MenuContent align="end">
                <MenuItem onSelect={() => side?.show("share")}>Sharing and people</MenuItem>
                <MenuItem onSelect={() => side?.show("activity")}>Activity</MenuItem>
                <MenuItem onSelect={() => side?.show("settings")}>Settings</MenuItem>
                <MenuSeparator />
                {state === "published" && <MenuItem onSelect={() => void unpublish()}>Unpublish</MenuItem>}
                {deletion && (
                  <MenuItem tone="danger" onSelect={() => void remove()}>
                    Delete room
                  </MenuItem>
                )}
              </MenuContent>
            </Menu>
          </>
        )}
      </div>
    </header>
  );
}
