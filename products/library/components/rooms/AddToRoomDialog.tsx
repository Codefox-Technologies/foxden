"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { formatDate } from "@codefox/shared/format";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm } from "@/packages/brand/react/ActionForm";
import { toastRefusal } from "./failed";
import { Field, Input, Select, Textarea } from "@/packages/brand/react/controls";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/packages/brand/react/Dialog";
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

/**
 * The page view's "Add to a room": which room, which version, what visitors call it. It opens on the
 * room used last (where this page may go there), with the version already picked, so the common case
 * is one press of Add and publish, or ⌘↩.
 */
export function AddToRoomDialog({ pageId, title }: { pageId: string; title: string }) {
  const [view, setView] = useState<AddToRoomView | { error: string } | null>(null);
  /** The room whose people were named, after a first press of Add and publish. */
  const [warned, setWarned] = useState<AddToRoomView["rooms"][number] | null>(null);
  const [, start] = useTransition();
  return (
    <Dialog
      onOpenChange={(open) => {
        setWarned(null);
        if (open)
          start(async () => {
            const got = await readRooms(pageId);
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
        <DialogDescription>Visitors see the version you pick, and nothing newer until it is published to the room.</DialogDescription>
        {!view ? (
          <p className="fx-hint">Reading the rooms…</p>
        ) : "error" in view ? (
          <p role="alert">{view.error}</p>
        ) : view.marked ? (
          // Marked internal or confidential (0059): no room shows it, so the dialog says so before anything is picked.
          <p className="lib-banner" role="note">
            This page is marked {view.marked}, so it cannot go in a room. Its editors can change how it is marked in its page info, under More actions, Mark as.
          </p>
        ) : !view.rooms.length ? (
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
              // Into a room people already have: name them first, and publish on the second press (den gate G6).
              const room = view.rooms.find((r) => r.id === String(new FormData(event.currentTarget).get("roomId") ?? ""));
              if (!room?.people.length || warned?.id === room.id) return;
              event.preventDefault();
              setWarned(room);
            }}
            onSuccess={(_state, form) => writeChoice(ROOM_KEY, String(new FormData(form).get("roomId") ?? "") || null)}
          >
            <Field label="Room">
              <Select name="roomId" required defaultValue={readChoice(ROOM_KEY, view.rooms.map((r) => r.id)) ?? view.rooms[0]!.id} search={view.rooms.length > 8}>
                {view.rooms.map((r) => (
                  <option key={r.id} value={r.id}>{`${r.name} (${r.space})`}</option>
                ))}
              </Select>
            </Field>
            <Field label="Version">
              <Select name="version" defaultValue={String(view.preselect ?? view.versions[0]!.number)} search={view.versions.length > 8}>
                {view.versions.map((v) => (
                  <option key={v.number} value={v.number}>{`Version ${v.number}${v.name ? `, ${v.name}` : ""}, ${formatDate(v.createdAt)}`}</option>
                ))}
              </Select>
            </Field>
            <Field label="Title (optional)" hint="What visitors see. The page's title when blank.">
              <Input name="title" maxLength={200} defaultValue="" placeholder={view.title} autoComplete="off" />
            </Field>
            <Field label="Summary (optional)">
              <Textarea name="summary" maxLength={600} rows={2} />
            </Field>
            {warned && (
              <p className="lib-banner" role="note">
                {warned.name} is for {people(warned.people)}: once published, they see this version there.
              </p>
            )}
            <div className={styles.formActions}>
              <button type="submit" className="fx-btn fx-btn-primary">{warned ? "Publish to them" : "Add and publish"}</button>
              <Link className="fx-btn fx-btn-ghost" href={newRoomHref(pageId, view.spaceSlug)}>New room for this page</Link>
            </div>
          </ActionForm>
        )}
      </DialogContent>
    </Dialog>
  );
}
