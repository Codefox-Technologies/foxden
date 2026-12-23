import type { DbOrTx } from "@/lib/db/client";
import type { JourneyPauseReason } from "@/lib/db/schema";
import { settleAsks } from "@/lib/notifications/service";
import { tellManagers, tellPerson } from "@/lib/notifications/tell";
import { PAUSE_WORDS } from "./words";

const href = (id: string) => `/journeys/${id}`;

export async function tellWaiting(tx: DbOrTx, j: { id: string; name: string }, kind: "start" | "publish"): Promise<void> {
  await tellManagers(tx, {
    topic: "asks",
    tone: "accent",
    title: `${j.name}: ${kind === "start" ? "asked to start" : "a change asked to go live"} through a tool`,
    body: "An agent or an assistant asked for it. It waits for you: let it go, or send it back with a reason.",
    href: href(j.id),
    groupKey: `journey:${j.id}:ask`,
  });
}

export async function tellApproved(tx: DbOrTx, to: string | null, j: { id: string; name: string }, kind: "start" | "publish", by: string): Promise<void> {
  await tellPerson(tx, to, { topic: "answers", tone: "success", title: `${j.name}: ${kind === "start" ? "started" : "the change went live"}`, body: "A person let it go as you asked.", href: href(j.id) }, by);
}

export async function tellSentBack(tx: DbOrTx, to: string | null, j: { id: string; name: string }, reason: string, by: string): Promise<void> {
  await tellPerson(tx, to, { topic: "answers", tone: "warning", title: `${j.name}: sent back to draft`, body: reason, href: href(j.id) }, by);
}

export async function tellPaused(tx: DbOrTx, j: { id: string; name: string }, reason: JourneyPauseReason, detail: string | null): Promise<void> {
  await tellManagers(tx, {
    topic: "trouble",
    tone: "danger",
    title: `${j.name} paused itself: ${PAUSE_WORDS[reason]}${detail && reason !== "domain" ? ` (${detail})` : ""}`,
    // Nobody chose a pause for the domain, so it lifts by itself (`./domains.ts`); every other one waits for a person.
    body:
      reason === "domain"
        ? `${detail ? `${detail} ` : ""}It resumes by itself once its sending domain passes two checks in a row. People still leave by its rules.`
        : "Nothing moves and nobody enters until a person who can manage it resumes it. People still leave by its rules.",
    href: href(j.id),
    groupKey: `journey:${j.id}:paused`,
  });
}

export async function tellResumed(tx: DbOrTx, j: { id: string; name: string }, domains: readonly string[], held: number): Promise<void> {
  await tellManagers(tx, {
    topic: "trouble",
    tone: "success",
    title: `${j.name} resumed by itself`,
    body: `${domains.join(" and ")} passed two checks in a row. ${held === 0 ? "No email waited while it was paused." : held === 1 ? "The 1 email it held while paused goes now." : `The ${held.toLocaleString("en-GB")} emails it held while paused go now.`}`,
    href: href(j.id),
    groupKey: `journey:${j.id}:resumed`,
  });
}

/** Nobody is held any more: the notice is read for every manager. */
export const settleHeld = (tx: DbOrTx, id: string): Promise<void> => settleAsks(tx, { topic: "asks", groupKey: `journey:${id}:held` });

export async function tellHeld(tx: DbOrTx, j: { id: string; name: string }, byTool = false): Promise<void> {
  await tellManagers(tx, {
    topic: "asks",
    tone: "warning",
    title: byTool ? `${j.name}: people a tool added or changed want to enter` : `${j.name}: more people than its daily limit want to enter`,
    body: byTool
      ? "An assistant's change brought them, so they wait for a person while assistants do. Let them in, or leave them out, on its page."
      : "They wait for you on its page: let them in, or leave them out.",
    href: `${href(j.id)}?people=held`,
    groupKey: `journey:${j.id}:held`,
  });
}

export async function tellStalled(tx: DbOrTx, j: { id: string; name: string }, what: "scan" | "advance"): Promise<void> {
  await tellManagers(tx, {
    topic: "trouble",
    tone: "danger",
    title: what === "scan" ? `${j.name}: nobody new has entered, its scan has not finished` : `${j.name}: people due to move have waited a quarter of an hour and more`,
    body: "It is tried again by itself. The journey's page says since when; if it stays, tell whoever looks after this server.",
    href: href(j.id),
    groupKey: `journey:${j.id}:stalled`,
  });
}
