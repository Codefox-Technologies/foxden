"use client";

import Link from "next/link";
import { useRef, useState, useTransition } from "react";
import { formatDate } from "@codefox/shared/format";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm } from "@/packages/brand/react/ActionForm";
import { toastNotice, toastRefusal } from "@/components/settings/saved";
import { Field, Input, Select, Textarea } from "@/packages/brand/react/controls";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/packages/brand/react/Dialog";
import { Alert } from "@/packages/brand/react/Notice";
import { EmptyState } from "@/packages/brand/react/feedback";
import { readChoice, writeChoice } from "@/packages/brand/react/storage";
import { toastError } from "@/packages/brand/react/toast-store";
import { BriefcaseIcon } from "@/components/icons";
import type { AddToRoomView } from "@/lib/rooms/screens";
import { addPageToRoomAction } from "@/app/(app)/rooms/actions";
import styles from "./rooms.module.css";

/** New room, opened from this page: a room for someone else goes in its space, and the page goes in once it is made. */
const newRoomHref = (pageId: string, spaceSlug: string | null) => `/rooms/new?${new URLSearchParams({ page: pageId, ...(spaceSlug ? { space: spaceSlug } : {}) })}`;

/** The dialog's view, read with a GET (app/api/pages/[id]/rooms): opening it writes nothing. Its versions' times come back as dates. */
async function readRooms(pageId: string): Promise<AddToRoomView | { error: string }> {
  try {
    const res = await fetch(`/api/pages/${encodeURIComponent(pageId)}/rooms`, { cache: "no-store" });
    return JSON.parse(await res.text(), (key, value) => (key === "createdAt" && typeof value === "string" ? new Date(value) : value));
  } catch {
    return { error: "Could not read the rooms. Check your connection, then open Add to a room again." };
  }
}

/** Names as a sentence says them: "Willem", "Willem and Zia", "Willem, Zia and Ana". */
const people = (names: readonly string[]) => (names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);

/** The room this person added a page to last: the next page usually goes to the same deal's room. */
const ROOM_KEY = "library:last-room";

type Choice = AddToRoomView["rooms"][number];

function audience(room: Choice) {
  if (room.status === "draft") return "This room is a draft. Visitors cannot open it until you publish it.";
  if (room.status === "closed") return "This room stays closed until you publish it again.";
  if (room.access === "open") return "Anyone with the room link can join.";
  const names = people(room.people.slice(0, 3));
  const others = room.people.length > 3 ? ` and ${room.people.length - 3} more` : "";
  const named = names ? `Invited guests include ${names}${others}.` : "";
  if (room.access === "domain") return `People with a verified address at ${people(room.allowedDomains) || "an allowed domain"} can join. ${named}`;
  return named || "Only named guests can open this room. No one has been invited yet.";
}

export function AddToRoomDialog({ pageId, title }: { pageId: string; title: string }) {
  const [view, setView] = useState<AddToRoomView | { error: string } | null>(null);
  const [roomId, setRoomId] = useState("");
  const [version, setVersion] = useState("");
  const [warned, setWarned] = useState(false);
  const request = useRef(0);
  const [, start] = useTransition();
  const room = view && !("error" in view) ? view.rooms.find((r) => r.id === roomId) : null;
  const needsReview = room?.status === "live" && (room.access !== "named" || room.people.length > 0);
  return (
    <Dialog
      onOpenChange={(open) => {
        const current = ++request.current;
        setWarned(false);
        if (open)
          start(async () => {
            const got = await readRooms(pageId);
            if (request.current !== current) return;
            if (!("error" in got)) {
              setRoomId(readChoice(ROOM_KEY, got.rooms.map((r) => r.id)) ?? got.rooms[0]?.id ?? "");
              setVersion(String(got.preselect ?? got.versions[0]?.number ?? ""));
            }
            setView(got);
            if ("error" in got) toastError("The rooms could not be read", new Error(got.error));
          });
        else setView(null);
      }}
    >
      <DialogTrigger className="fx-btn" data-page-action="room" aria-keyshortcuts="A">
        <BriefcaseIcon />
        <span>Add to a room</span>
      </DialogTrigger>
      <DialogContent size="md" closeLabel="Close" aria-label={`Add ${title} to a room`}>
        <DialogTitle>Add to a room</DialogTitle>
        <DialogDescription>Choose a room and check what visitors will see.</DialogDescription>
        {!view ? (
          <p className="fx-hint">Reading the rooms…</p>
        ) : "error" in view ? (
          <p role="alert">{view.error}</p>
        ) : view.marked ? (
          // Marked internal or confidential (0059): no room shows it, so the dialog says so before anything is picked.
          <p className="lib-banner" role="note">
            This page is marked {view.marked}, so it cannot go in a room. Its editors can change how it is marked in its page info, under More actions, Mark as.
          </p>
        ) : !room ? (
          <EmptyState bare moment="empty" title="No room can show this page yet" hint="A room shows pages from its own space, and from spaces that let rooms show theirs. Make a room for whoever this page is for, and it goes in.">
            <Link className="fx-btn fx-btn-sm fx-btn-primary" href={newRoomHref(pageId, view.spaceSlug)}>New room</Link>
          </EmptyState>
        ) : !view.versions.length ? (
          <p className="fx-hint">This page has no saved version yet. Save a version of it first.</p>
        ) : (
          <ActionForm<ActionState>
            action={addPageToRoomAction.bind(null, pageId)}
            className={styles.form}
            closeDialogOnSuccess
            onError={toastRefusal("It was not added to the room")}
            onSubmit={(event) => {
              if (!needsReview || warned) return;
              event.preventDefault();
              setWarned(true);
            }}
            onSuccess={(state) => {
              writeChoice(ROOM_KEY, room.id);
              toastNotice(state);
            }}
          >
            <input type="hidden" name="review" value={room.review} />
            <Field label="Room">
              <Select name="roomId" required value={room.id} onChange={(event) => {
                setRoomId(event.currentTarget.value);
                setWarned(false);
              }} search={view.rooms.length > 8}>
                {view.rooms.map((r) => (
                  <option key={r.id} value={r.id}>{`${r.name} (${r.space})`}</option>
                ))}
              </Select>
            </Field>
            {room.keepsUp ? (
              <>
                <input type="hidden" name="version" value={view.followingVersion ?? ""} />
                <Alert tone="warning" size="sm" title="This room follows updates">
                  {view.followingVersion
                    ? `Version ${view.followingVersion} is available now. Later saved versions appear automatically once they can be shared. Choose a room with fixed versions to keep this one unchanged.`
                    : "No saved version can be shared yet."}
                </Alert>
              </>
            ) : (
              <Field label="Version" hint="Visitors see this version until you publish another one.">
                <Select name="version" required value={version} onChange={(event) => {
                  setVersion(event.currentTarget.value);
                  setWarned(false);
                }} search={view.versions.length > 8}>
                  {view.versions.map((v) => (
                    <option key={v.number} value={v.number}>{`Version ${v.number}${v.name ? `, ${v.name}` : ""}, ${formatDate(v.createdAt)}`}</option>
                  ))}
                </Select>
              </Field>
            )}
            <Field label="Title (optional)" hint="What visitors see. The page's title when blank.">
              <Input name="title" maxLength={200} defaultValue="" placeholder={view.title} autoComplete="off" />
            </Field>
            <Field label="Summary (optional)">
              <Textarea name="summary" maxLength={600} rows={2} />
            </Field>
            <div role="status">
              {warned ? (
                <Alert tone="warning" size="sm" title={`Publish version ${room.keepsUp ? view.followingVersion : version} to ${room.name}?`}>
                  {audience(room)}
                </Alert>
              ) : <p className="fx-hint">{audience(room)}</p>}
            </div>
            <div className={styles.formActions}>
              <button type="submit" className="fx-btn fx-btn-primary" disabled={room.keepsUp && !view.followingVersion}>
                {room.status === "draft" ? "Add to draft" : room.status === "closed" ? "Add to closed room" : warned ? "Publish to room" : needsReview ? "Review and publish" : "Add and publish"}
              </button>
              <Link className="fx-btn fx-btn-ghost" href={newRoomHref(pageId, view.spaceSlug)}>New room for this page</Link>
            </div>
          </ActionForm>
        )}
      </DialogContent>
    </Dialog>
  );
}
