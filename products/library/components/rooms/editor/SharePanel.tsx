"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import { useConfirm } from "@/packages/brand/react/Dialog";
import { Icon } from "@/packages/brand/react/icons";
import { toast, toastError } from "@/packages/brand/react/toast-store";
import { removeUnopenedAction } from "@/app/(app)/rooms/[id]/people-actions";
import { caught } from "../failed";
import type { InviteeListItem } from "@/lib/rooms/invitees";
import { PeopleList, type PeopleGate } from "../PeopleList";
import { WhoCanOpen } from "../WhoCanOpen";
import { AddPeople, suggestDomain, type ShareData } from "./AddPeople";
import { useRoomSide } from "./RoomWork";
import e from "./editor.module.css";

/**
 * The side panel's Share: who can open the room, changed in place once it is
 * published, and the people who have it, each with where they stand and their own link. Add people opens one small
 * dialog (components/rooms/editor/AddPeople.tsx); the bar's Add people and Publish's open the same one.
 */
export function SharePanel({ data, state, manage, waitsFor = null, gate }: { data: ShareData; state: "draft" | "published" | "closed"; manage: boolean; /** What publishing waits for that the room itself cannot fix, such as email (lib/rooms/ready.ts). */ waitsFor?: string | null; gate?: PeopleGate }) {
  const side = useRoomSide();
  const [adding, setAdding] = useState(false);
  const [sending, setSending] = useState<InviteeListItem[] | null>(null);
  const asked = side?.addPeople ?? 0;
  useEffect(() => {
    if (asked > 0 && manage && data.out) setAdding(true);
  }, [asked, manage, data.out]);
  const live = useMemo(() => data.people.filter((p) => !p.revokedAt), [data.people]);
  const mail = data.mail && !data.closed;
  // Never sent, copied nor opened: the ones a send together is for.
  const unsent = live.filter((p) => p.copyable && !p.blocked && !p.sentAt && !p.linkCopiedAt && !p.lastSeenAt && !p.unverified);
  // Came by the room's link and never got past the join (the room was never served to them): what a passed-around
  // link leaves behind, cleared in one step. Someone who was served the front page has opened the room, and is not one.
  const unopened = live.filter((p) => p.neverArrived);
  const confirm = useConfirm();
  const [clearing, startClearing] = useTransition();
  const clearUnopened = async () => {
    const n = unopened.length;
    if (!(await confirm({ title: n === 1 ? "Remove the person who never came in?" : `Remove the ${n} people who never came in?`, message: "They gave a name at the room's link and the room was never opened at the link they were given. Those links stop working; anyone who comes back says who they are again.", confirmLabel: "Remove them", tone: "danger" }))) return;
    startClearing(async () => {
      const done = await caught("Nobody was removed", removeUnopenedAction(data.roomId));
      if (!done) return;
      if (done.error) toastError("Nobody was removed", new Error(done.error));
      else if (done.notice) toast(done.notice, { tone: "success" });
    });
  };
  const words = data.access === "open" ? "Anyone with the link can open it." : data.access === "domain" ? `Anyone at ${data.allowed.join(", ") || "the company"} can open it.` : "Only the people named here can open it.";
  return (
    <div className={e.panel}>
      <section className={e.panelSection} aria-labelledby="side-access">
        <h2 id="side-access" className={e.panelHead}>
          Who can open it
        </h2>
        {state === "draft" ? (
          <p className={e.panelNote}>{waitsFor ?? "Nobody yet. You choose when you publish."}</p>
        ) : state === "closed" ? (
          <p className={e.panelNote}>Nobody: it is closed, and every link says so. Publish it again to open them.</p>
        ) : manage ? (
          <WhoCanOpen labelledBy="side-access" facts={{ roomId: data.roomId, access: data.access, mail: data.mail, allowed: data.allowed, openJoins: data.openJoins }} suggested={suggestDomain(live.map((p) => p.email), data.blocked)} closed={data.closed} />
        ) : (
          <p className={e.panelNote}>{words}</p>
        )}
      </section>
      <section className={e.panelSection} aria-labelledby="side-people">
        <div className={e.panelHeadRow}>
          <h2 id="side-people" className={e.panelHead}>
            People {live.length > 0 && <span className={e.panelCount}>{live.length}</span>}
          </h2>
          {/* A draft takes no people: nobody is given a link to a room that is not published (lib/rooms/rooms.ts `requireOut`). */}
          {manage && !data.closed && data.out && (
            <button type="button" className="fx-btn fx-btn-sm" onClick={() => setAdding(true)}>
              <Icon name="user-plus" />
              <span>Add people</span>
            </button>
          )}
        </div>
        {manage && mail && unsent.length > 0 && (
          <div className={e.unsent}>
            <span>{unsent.length === 1 ? `${unsent[0]!.name} has not been sent their invitation.` : `${unsent.length} people have not been sent their invitation.`}</span>
            <button type="button" className="fx-btn fx-btn-sm" onClick={() => setSending(unsent)}>
              {unsent.length === 1 ? "Send it" : `Send all ${unsent.length}`}
            </button>
          </div>
        )}
        {manage && unopened.length > 0 && (
          <div className={e.unsent}>
            <span>{unopened.length === 1 ? "1 person gave a name at the link and never came in." : `${unopened.length} people gave a name at the link and never came in.`}</span>
            <button type="button" className="fx-btn fx-btn-sm" disabled={clearing} onClick={() => void clearUnopened()}>
              Remove them
            </button>
          </div>
        )}
        {live.length ? (
          <PeopleList people={live} label="People with access" gate={gate} roomId={data.roomId} roomName={data.roomName} organisation={data.organisation} manage={manage} mail={mail} contents={data.ownerContents} />
        ) : (
          <p className={e.panelNote}>{manage && !data.out ? "Nobody yet. Publish the room first, then add the people it is for: nobody is given a link to a draft." : manage ? (data.access === "named" ? "Nobody yet. Add the people it is for, and each gets a link of their own." : "Nobody yet. People who open the link show up here, and you can add people by name too.") : "Nobody has it yet."}</p>
        )}
        {manage && data.blocked.length > 0 && <p className={e.panelNote}>No one at {data.blocked.join(", ")} can be added or let in.</p>}
      </section>
      {manage && data.out && <AddPeople data={data} open={adding} onOpenChange={(open) => (open ? setAdding(true) : (setAdding(false), setSending(null)))} existing={sending} />}
    </div>
  );
}
