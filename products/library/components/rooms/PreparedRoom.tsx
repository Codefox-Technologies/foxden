"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Person } from "@/packages/brand/react/Avatar";
import { CardHeader } from "@/packages/brand/react/Card";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogTitle, DialogTrigger } from "@/packages/brand/react/Dialog";
import { EmptyState } from "@/packages/brand/react/feedback";
import { Icon } from "@/packages/brand/react/icons";
import { Alert } from "@/packages/brand/react/Notice";
import { resolvePersonHues } from "@/packages/brand/react/person-hues";
import { RowActions } from "@/packages/brand/react/RowActions";
import { toast, toastError } from "@/packages/brand/react/toast-store";
import { publishPreparedAction, removePlannedPersonAction } from "@/app/(app)/rooms/[id]/publish-actions";
import { caught } from "./failed";
import styles from "./rooms.module.css";

/**
 * A room an agent prepared (release 7, item 6; lib/rooms/prepare.ts), on its page: the line saying who prepared it and
 * that nothing has reached anyone, Publish in the head (the one door out, which names everyone and what they will
 * open before anything goes, G6), and the people it was prepared for, who have no link until then.
 */

export interface PlannedPerson {
  id: string;
  name: string;
  email: string;
  company: string | null;
}

/** Who can open the room once it is published, as it was prepared (0092). */
const OPENS_FOR = {
  named: "only the people named can open it, each with a link of their own",
  domain: "anyone at an allowed email domain can open it with the room's link",
  open: "anyone with the room's link can open it",
} as const;

/** Who prepared it, and what that means, under the room's head; `opens` is the way in it was prepared with, where one was said. */
export function PreparedNote({ by, as, manage, opens }: { by: string; as: "draft" | "suggestion"; manage: boolean; opens?: keyof typeof OPENS_FOR | null }) {
  const title = as === "suggestion" ? `Suggested by ${by}` : `Prepared by ${by}`;
  return (
    <Alert tone="info" role="note" title={title} data-prepared={as}>
      Nothing has been sent and no link works yet: the room does nothing until {manage ? "you publish it" : "someone managing it publishes it"}
      {as === "suggestion" ? ", which accepts the suggestion" : ""}.{opens ? ` It was prepared so that, once published, ${OPENS_FOR[opens]}.` : ""} Reverting the agent&apos;s session takes back what it did.
    </Alert>
  );
}

/** Publish: names everyone it goes to and what they will open, then publishes in one step. */
export function PublishRoom({ roomId, roomName, people, contents, mail, look = "primary" }: { roomId: string; roomName: string; people: PlannedPerson[]; contents: string; mail: boolean; look?: "primary" | "step" }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, start] = useTransition();
  const send = mail && people.length > 0;
  const publish = () =>
    start(async () => {
      const done = await caught("The room was not published", publishPreparedAction(roomId, send));
      if (!done) return;
      if (done.error) return void toastError("The room was not published", new Error(done.error));
      setOpen(false);
      toast(done.notice ?? "It is published.", { tone: "success" });
      router.refresh();
    });
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger className={look === "primary" ? "fx-btn fx-btn-primary" : styles.stepAction}>
        {look === "primary" && <Icon name="send" />}
        <span>Publish</span>
      </DialogTrigger>
      <DialogContent size="md" closeLabel="Close" dismissible={!busy}>
        <DialogTitle>Publish {roomName}?</DialogTitle>
        <DialogDescription>
          {people.length
            ? send
              ? "Each of them gets an invitation from you, with a link of their own:"
              : "Each of them gets a link of their own, to copy from Share and send yourself:"
            : "Nobody is on it yet: once it is published, Share adds the people it is for."}
        </DialogDescription>
        {people.length > 0 && (
          <ul className={styles.people} aria-label="Who it goes to">
            {people.map((p) => (
              <li key={p.id} className={styles.person}>
                <span className={styles.personMain}>
                  <Person name={p.name} detail={p.email} />
                </span>
              </li>
            ))}
          </ul>
        )}
        <p className={styles.meta}>They will open {contents}.</p>
        <DialogFooter>
          <DialogClose className="fx-btn" disabled={busy}>
            Cancel
          </DialogClose>
          <button type="button" className="fx-btn fx-btn-primary" disabled={busy} onClick={publish}>
            {send ? "Publish and send" : "Publish"}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The people a held room was prepared for: by name and address, with no link yet, each taken off before publishing. */
export function PlannedPeople({ roomId, roomName, manage, people }: { roomId: string; roomName: string; manage: boolean; people: PlannedPerson[] }) {
  const hues = new Map(resolvePersonHues(people.map((p) => ({ id: p.id }))).map((r) => [r.id, r.hue]));
  return (
    <section id="people" className={`fx-card ${styles.builderCard}`} aria-labelledby="people-title">
      <CardHeader title={<span id="people-title">People</span>} count={people.length} subtitle="Who it was prepared for. They get nothing until it is published." />
      {people.length ? (
        <div className={styles.cardPeople}>
          <ul className={styles.people} aria-label="People it was prepared for">
            {people.map((p) => (
              <li key={p.id} className={styles.person}>
                <span className={styles.personMain}>
                  <Person name={p.name} detail={p.company ? `${p.email} · ${p.company}` : p.email} hue={hues.get(p.id)} />
                </span>
                <span className={styles.personState}>
                  <small>No link yet</small>
                </span>
                {manage && (
                  <span className={styles.personActions}>
                    <RowActions
                      label={`More for ${p.name}`}
                      actions={[{ label: "Take off", tone: "danger", confirm: { title: `Take ${p.name} off ${roomName}?`, message: "They have nothing yet, so nothing stops: they are only left out when it is published.", confirmLabel: "Take off", tone: "danger" }, run: () => removePlannedPersonAction(roomId, p.id), done: `${p.name} is off the list.` }]}
                    />
                  </span>
                )}
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <div className={styles.empty}>
          <EmptyState moment="empty" title="Nobody yet" hint="Once it is published, Share adds the people it is for." />
        </div>
      )}
    </section>
  );
}
