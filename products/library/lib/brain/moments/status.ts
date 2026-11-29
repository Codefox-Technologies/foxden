/**
 * What an admin sees of each moment (H11): on Settings, Brain and in `describe_brain`. For each, what
 * it does, whether it is on, what it is waiting for (Admin not connected or not delivering, switched off, the other
 * product not linked, another part of the brain it needs, no agent to act as) and its last result, in words. Ids and codes only come from the inbox; the
 * words are here, once.
 */
import { and, desc, eq, lt } from "drizzle-orm";
import { adminConnected, adminPeer, env, fennecPeer, type Env } from "@/lib/config/env";
import type { Db, DbOrTx } from "@/lib/db/client";
import { suiteEventInbox } from "@/lib/db/schema";
import { IDENTITY_WORDS, namedIdentity } from "../identity";
import { OFF_WORDS, orgSwitch, pageOptions, partTitle, whyOff, type BrainWords } from "../settings";
import { MOMENT_IDS, MOMENTS, momentOptions, type MomentId } from "./registry";
import { WITHDRAW_WORDS, waitingWithdrawals } from "./signed";
import { SUBSCRIPTION_WORDS, subscription } from "./subscribe";

/** How long a kept event stays: well past Admin's seven days and its day of retries, so a replay still finds it. */
export const INBOX_DAYS = 30;

/** `needs-part`: another part of the brain it acts through is off, or not set to show what it would (H12: client pages, the stage). */
export type MomentWait = "not-paired" | "switched-off" | "not-linked" | "needs-part" | "not-delivered" | "identity";

export interface MomentLast {
  at: Date;
  status: string;
  result: string;
  words: string;
  detail: Record<string, unknown> | null;
}

export interface MomentView {
  id: MomentId;
  name: string;
  what: string;
  /** Who reads what it files, where that widens; null where it files nothing. */
  reads: string | null;
  event: string;
  on: boolean;
  waitingFor: MomentWait | null;
  waitingWords: string | null;
  last: MomentLast | null;
  /** Withdrawals of what it filed that could not be done yet, by reason, with what would let them (H11 review). */
  withdrawals: Array<{ reason: string; count: number; words: string }>;
}

/** What the deal-stage moment waits for while the overview pages cannot show a move (H12), as the Brain screen says it. */
const PAGE_WAITS = {
  "page-off": (w: BrainWords) => `Waiting for ${partTitle("page", w)}: it is switched off, so there is no overview page to keep.`,
  "ai-off": (w: BrainWords) => `Waiting for ${partTitle("page", w)}, which needs AI: ${OFF_WORDS["ai-off"]}`,
  "stage-hidden": (w: BrainWords) => `Waiting for ${partTitle("page", w)} to show the deal's stage: until a manager turns that on there, the page says nothing of a deal's stage, so a move has nothing to show.`,
} as const;

/** A result's code, in words an admin reads. */
export function resultWords(result: string, detail: Record<string, unknown> | null, words: BrainWords): string {
  const said = (k: string) => (typeof detail?.[k] === "string" ? (detail[k] as string) : "");
  switch (result) {
    case "filed":
      return `Filed the signed copy in its ${words.space}.`;
    case "filed-before":
      return "Filed already: nothing was filed twice.";
    case "not-a-room-document":
      return `No place: Corsac's event names only the document, and no room here sent it, so nothing says whose ${words.space} it belongs in. Nothing was filed.`;
    case "not-a-client-space":
      return `No place: the room that sent it is not in a ${words.space}. Nothing was filed.`;
    case "practice":
      return "A practice document in Corsac's test mode: not filed.";
    case "gone":
      return "Corsac no longer has the document: nothing was filed.";
    case "not-completed":
      return "Corsac does not say it is signed now: nothing was filed.";
    case "before-on":
      return "Signed before this moment was switched on here, or while it was off: not filed. The moment files only what is signed while it is on.";
    case "corsac-not-connected":
      return MOMENTS["corsac-signed"].needs.words;
    case "suggest-only":
    case "narrowed":
    case "read-only":
    case "no-right":
      return `No place: ${said("why")} ${said("fix")}`.trim();
    case "space-off":
      return OFF_WORDS["space-off"];
    case "switched-off":
      return "Switched off before it was handled: nothing was done.";
    case "noted":
      return "Noted: a deal moved to another stage. No page changes yet.";
    case "taken":
      return `Received a phone call: its notes are filed in its client's ${words.space} once Cape has written them, if Fennec files its other party under a client.`;
    case "cape-not-paired":
      return MOMENTS["cape-calls"].needs.words;
    case "ended-before-on":
      return "The call ended before this moment was switched on here, or while it was off: not filed. The moment files only calls that end while it is on.";
    case "call-notes-off":
      return "Call notes were switched off when it came: nothing of the call was kept.";
    case "withdrawn":
      return "Cape had deleted the call: nothing was filed.";
    // The deal-stage moment (H12).
    case "page-queued":
      return detail?.won === true
        ? `A deal was won in Fennec: its ${words.space}'s overview page is being kept again, and its Delivery section starts or stays.`
        : `A deal moved to another stage in Fennec: its ${words.space}'s overview page is being kept again, with the stage as Fennec says it now.`;
    case "page-later":
      return `A deal moved in Fennec, and the brain has kept as many overview pages as it may this hour: the page is kept on a later round, within the hour.`;
    case "older":
      return "An older move of a deal than one already heard: nothing was done, and the page keeps following the newer one.";
    case "moved-before-on":
      return "Moved before this moment was switched on here, or while it was off: nothing was done. The moment follows only what moves while it is on.";
    case "page-off":
    case "ai-off":
    case "stage-hidden":
      return `${PAGE_WAITS[result](words)} Nothing was done.`;
    case "fennec-not-linked":
      return MOMENTS["fennec-stage"].needs.words;
    case "deal-gone":
      return "Fennec no longer has the deal: nothing was done.";
    case "no-space":
      return `No place: neither the deal nor its company in Fennec has a ${words.space} here. No space was made, and nothing was done.`;
    case "not-asked":
      return `No place: the deal's space is not one an overview page is kept in. Nothing was done.`;
    case "failed":
      return `Parked after its last try: ${said("reason")}`;
    default:
      return `Stopped: ${result}.`;
  }
}

async function lastOf(db: DbOrTx, organisationId: string, moment: MomentId, words: BrainWords): Promise<MomentLast | null> {
  const [row] = await db
    .select({ at: suiteEventInbox.receivedAt, status: suiteEventInbox.status, result: suiteEventInbox.result, detail: suiteEventInbox.detail })
    .from(suiteEventInbox)
    .where(and(eq(suiteEventInbox.organisationId, organisationId), eq(suiteEventInbox.moment, moment)))
    .orderBy(desc(suiteEventInbox.receivedAt))
    .limit(1);
  if (!row) return null;
  if (row.status === "queued") return { at: row.at, status: row.status, result: "queued", words: "Received: waiting for its turn in the delivery lane.", detail: null };
  return { at: row.at, status: row.status, result: row.result ?? row.status, words: resultWords(row.result ?? row.status, row.detail, words), detail: row.detail };
}

export async function momentViews(db: Db, organisationId: string, words: BrainWords, e: Env = env()): Promise<MomentView[]> {
  const part = await orgSwitch(db, organisationId, "moments");
  const options = momentOptions(part.options);
  const held = await subscription(db);
  const identity = await namedIdentity(db, organisationId);
  const out: MomentView[] = [];
  for (const id of MOMENT_IDS) {
    const m = MOMENTS[id];
    const on = part.on && options[id];
    let waitingFor: MomentWait | null = null;
    let waitingWords: string | null = null;
    const wait = (w: MomentWait, s: string) => {
      waitingFor ??= w;
      waitingWords ??= s;
    };
    if (!adminPeer(e)) wait("not-paired", SUBSCRIPTION_WORDS.not_configured);
    if (!part.on) wait("switched-off", OFF_WORDS["switched-off"]);
    else if (!options[id]) wait("switched-off", "Switched off: a manager switches it on here.");
    if (!m.needs.linked(e)) wait("not-linked", m.needs.words);
    // The deal-stage moment acts through the overview pages, and only where they show a deal's stage (H12).
    if (id === "fennec-stage") {
      const pageOff = await whyOff(db, organisationId, "page", null, e);
      if (pageOff) wait("needs-part", PAGE_WAITS[pageOff === "ai-off" ? "ai-off" : "page-off"](words));
      else if (!pageOptions((await orgSwitch(db, organisationId, "page")).options).showStage) wait("needs-part", PAGE_WAITS["stage-hidden"](words));
    }
    if (on && adminPeer(e)) {
      if (!held || !held.asked.includes(m.type)) wait("not-delivered", "Vulpes has not asked Foxden Admin for this event yet: it asks within minutes.");
      else if (held.status !== "subscribed") wait("not-delivered", SUBSCRIPTION_WORDS[held.status ?? "unreachable"]);
      else if (held.enabled === false) wait("not-delivered", "An operator paused Vulpes' subscription on Foxden Admin's Agent events page.");
      else if (!held.types?.includes(m.type)) wait("not-delivered", "Foxden Admin does not deliver this event to Vulpes yet: Vulpes asks again within the hour.");
    }
    // A phone call is filed as call notes are (H14): through Fennec, and only while call notes are on too.
    if (id === "cape-calls" && !fennecPeer(e)) wait("not-linked", "Vulpes is not paired with Fennec (LIBRARY_FENNEC_SECRET and Fennec's origin), which says whose client a call is.");
    if (id === "cape-calls" && !(await orgSwitch(db, organisationId, "listen")).on) wait("switched-off", "Call notes are switched off: a phone call is filed as call notes are, so switch call notes on too.");
    if ((!identity || !identity.active) && adminConnected(e)) wait("identity", identity ? IDENTITY_WORDS.suspended : IDENTITY_WORDS.none);
    const withdrawals = id === "corsac-signed" ? (await waitingWithdrawals(db, organisationId)).map((w) => ({ ...w, words: WITHDRAW_WORDS[w.reason] ?? WITHDRAW_WORDS.error! })) : [];
    out.push({ id, name: m.name, what: m.what(words), reads: m.reads(words), event: m.type, on, waitingFor, waitingWords, last: await lastOf(db, organisationId, id, words), withdrawals });
  }
  return out;
}

/** Events kept past {@link INBOX_DAYS}: dropped. What a moment filed is recorded by its page, never here. */
export async function purgeInbox(db: Db, now = new Date()): Promise<number> {
  const gone = await db
    .delete(suiteEventInbox)
    .where(lt(suiteEventInbox.receivedAt, new Date(now.getTime() - INBOX_DAYS * 86_400_000)))
    .returning({ id: suiteEventInbox.eventId });
  return gone.length;
}
