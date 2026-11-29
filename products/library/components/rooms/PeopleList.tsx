"use client";

import { useState, useTransition } from "react";
import { Person } from "@/packages/brand/react/Avatar";
import { copyText } from "@/packages/brand/react/copy";
import { useConfirm } from "@/packages/brand/react/Dialog";
import { Icon } from "@/packages/brand/react/icons";
import { RowActions, type RowAction } from "@/packages/brand/react/RowActions";
import { toast, toastError } from "@/packages/brand/react/toast-store";
import { StateChip } from "@/components/StateChip";
import { DayMonth } from "@/components/LocalTime";
import type { InviteeListItem } from "@/lib/rooms/invitees";
import { standing as gateStanding, standingSummary } from "@/lib/rooms/gate/person-words";
import type { PersonRecords, StepCard } from "@/lib/rooms/gate/screens";
import type { StepState } from "@/lib/rooms/gate/steps/step";
import { resolvePersonHues, type PersonHue } from "@/packages/brand/react/person-hues";
import { Records } from "./gate/GatePanel";
import { newInviteeLinkAction, revokeInviteeAction } from "@/app/(app)/rooms/actions";
import { copyLinkAction, sendInvitationsAction } from "@/app/(app)/rooms/[id]/people-actions";
import { caught } from "./failed";
import styles from "./editor/editor.module.css";

/**
 * Who has the room (the Share dialog and the room's People): each person's face and address, on the page
 * where they stand at the gate ("Hasn't accepted yet"), where their link stands (not sent, sent, copied, opened
 * and when last seen), Copy link, and a menu with Preview as them,
 * Send (after naming them and what they will open, G6) and Remove. A link made before Vulpes saved links says so
 * once, beside Make a new link, which asks first and says the old one stops: never made unasked.
 */

/** Where each person stands at the gate, and what they did there: People's own (Access lists no people). */
export interface PeopleGate {
  steps: StepCard[];
  progress: Record<string, { open: boolean; states: Array<{ stepId: string; state: StepState }> }>;
  records: Record<string, PersonRecords>;
  viewerId: string;
  manage: boolean;
}

export interface PeopleContext {
  roomId: string;
  roomName: string;
  organisation: string;
  manage: boolean;
  mail: boolean;
  /** "5 items; 2 open after you accept the NDA": what each person will open. */
  contents: string;
}

/** Where a person's link stands: a word, and the day it happened. */
function standing(p: InviteeListItem): { words: string; at: Date | null; tone: "success" | "info" | "quiet"; lead?: string } {
  if (p.lastSeenAt) return { words: "Opened", at: p.lastSeenAt, tone: "success", lead: "last seen" };
  if (p.sentAt) return { words: "Sent", at: p.sentAt, tone: "info" };
  if (p.linkCopiedAt) return { words: "Link copied", at: p.linkCopiedAt, tone: "quiet" };
  if (p.legacyToken) return { words: "From the old room", at: null, tone: "quiet" };
  // Someone who came by the room's link has their link already: nothing is left to send them.
  if (p.unverified) return { words: "Came by the link", at: p.createdAt, tone: "info" };
  return { words: "Not sent yet", at: null, tone: "quiet" };
}

const first = (name: string) => name.split(/\s+/)[0] ?? name;

function PersonRow({ person, ctx, hue, gate }: { person: InviteeListItem; ctx: PeopleContext; hue: PersonHue | undefined; gate?: PeopleGate }) {
  const [busy, start] = useTransition();
  const [records, setRecords] = useState(false);
  const stands = gate ? gateStanding(gate.steps, gate.progress[person.id]) : null;
  const kept = gate?.records[person.id];
  const confirm = useConfirm();
  const { roomId, roomName, organisation, manage, mail, contents } = ctx;
  const where = standing(person);
  const usable = person.copyable && !person.blocked;

  const copy = () =>
    start(async () => {
      const got = await caught("The link was not copied", copyLinkAction(roomId, person.id));
      if (!got) return;
      if (!got.ok) return void toastError("The link was not copied", new Error(got.error));
      if (await copyText(got.link)) toast(`${person.name}'s link is copied. Opening it yourself counts as their visit: use Preview as ${first(person.name)} to look.`, { tone: "success" });
      else toast(`Your browser did not let it be copied. ${person.name}'s link: ${got.link}`);
    });

  // Asked before the transition: a confirm opened inside one would wait for it to end.
  const renew = async () => {
    const yes = await confirm({
      title: `Make ${person.name} a new link?`,
      message: `Their current link stops at once${person.lastSeenAt ? ", so they will need the new one to come back" : ""}. The new one can be copied or sent from here.`,
      confirmLabel: "Make a new link",
    });
    if (!yes) return;
    start(async () => {
      const done = await caught("No new link was made", newInviteeLinkAction(roomId, person.id, false));
      if (!done) return;
      if (done.error) return void toastError("No new link was made", new Error(done.error));
      toast(`${person.name} has a new link. Copy it or send it from their row.`, { tone: "success" });
    });
  };

  const actions: RowAction[] = [
    // A plain new tab, opened in the press itself so no browser takes it for a pop-up.
    { label: `Preview as ${first(person.name)}`, run: () => void window.open(`/rooms/${roomId}/preview?as=${encodeURIComponent(person.id)}`, "_blank", "noopener") },
    ...(kept && gate?.steps.length ? [{ label: "What they did at each step", run: () => setRecords(true) }] : []),
    ...(mail && usable
      ? [
          {
            label: person.sentAt ? "Send again" : "Send invitation",
            confirm: {
              title: person.sentAt ? `Send ${person.name} their invitation again?` : `Send ${person.name} their invitation?`,
              message: `It goes to ${person.email}, outside ${organisation}, with their own link to ${roomName}: ${contents}.`,
              confirmLabel: "Send it",
            },
            run: () => sendInvitationsAction(roomId, [person.id]),
            done: `${person.name}'s invitation is on its way.`,
          },
        ]
      : []),
    {
      label: "Remove",
      tone: "danger",
      confirm: { title: `Remove ${person.name} from ${roomName}?`, message: "Their link stops opening at once, and they can no longer see anything in the room. What they read stays on record.", confirmLabel: "Remove", tone: "danger" },
      run: () => revokeInviteeAction(roomId, person.id),
      done: `${person.name} no longer has the room.`,
    },
  ];

  return (
    <li className={styles.person}>
      <span className={styles.personMain}>
        <Person name={person.name} detail={person.email} hue={hue} />
      </span>
      <span className={styles.personState}>
        <StateChip state={where.tone}>{where.words}</StateChip>
        {where.at && (
          <span>
            {where.lead ? `${where.lead} ` : ""}
            <DayMonth at={where.at} />
          </span>
        )}
        {person.unverified && <span>Address not checked</span>}
        {/* What many have still to do is said once over the list; a row says what is this person's own. */}
        {stands && !stands.todo && <span data-tone={stands.tone}>{stands.words}</span>}
        {person.blocked && <StateChip state="danger">Blocked domain</StateChip>}
      </span>
      {manage && (
        <span className={styles.personActions}>
          {person.copyable ? (
            usable && (
              <button type="button" className="fx-btn fx-btn-sm" disabled={busy} onClick={copy}>
                <Icon name="link" />
                <span>
                  Copy<span className="fx-sr-only"> {person.name}&apos;s</span> link
                </span>
              </button>
            )
          ) : null}
          <RowActions label={`More for ${person.name}`} actions={actions} />
        </span>
      )}
      {kept && gate && <Records roomId={roomId} name={person.name} records={kept} steps={gate.steps} decides={(approverId) => gate.manage || approverId === gate.viewerId} open={records} onOpenChange={setRecords} />}
      {manage && !person.copyable && (
        // Said once, on a line of its own across the row, beside what fixes it.
        <span className={styles.renew}>
          <span className={styles.meta}>This link was made before Vulpes saved links, so it can&apos;t be shown again.</span>
          <button type="button" className="fx-btn fx-btn-sm" disabled={busy} onClick={renew}>
            Make a new link<span className="fx-sr-only"> for {person.name}</span>
          </button>
        </span>
      )}
    </li>
  );
}

/** The live people, in the order they were added, each in a hue no one else on the list wears (den canon v9, 7.9). */
export function PeopleList({ people, label, gate, ...ctx }: PeopleContext & { people: InviteeListItem[]; label: string; gate?: PeopleGate }) {
  const hues = new Map(resolvePersonHues(people.map((p) => ({ id: p.id }))).map((r) => [r.id, r.hue]));
  const still = gate ? standingSummary(people.map((p) => gateStanding(gate.steps, gate.progress[p.id]))) : [];
  return (
    <>
      {still.length > 0 && (
        <p className={styles.standingNote} data-people-standing="">
          <Icon name="lock" />
          <span>{still.join(" ")}</span>
        </p>
      )}
      <ul className={styles.people} aria-label={label}>
        {people.map((p) => (
          <PersonRow key={p.id} person={p} ctx={ctx} hue={hues.get(p.id)} gate={gate} />
        ))}
      </ul>
    </>
  );
}
