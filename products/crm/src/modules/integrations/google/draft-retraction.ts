/**
 * For `scripts/retract-synced-drafts.ts`: sorts the synced emails Gmail answers 404 for. A draft's message
 * id is destroyed each time it is saved, discarded or sent, so a 404 may be draft residue or a real
 * message deleted from the mailbox, and stored data cannot tell. So this only rules out what is certainly
 * not residue (inbound mail, and rows a rep imported by hand) and leaves the rest to a person.
 */

import { isMailSync } from "@/modules/activities/sources";

export interface MissingRow {
  ledgerId: string;
  userId: string;
  contactId: string;
  contactName: string;
  /** Null when the connection is gone. */
  mailbox: string | null;
  title: string;
  occurredAt: Date;
  /**
   * `gmail-sync` / `outlook-sync` (the background sync) or `gmail-import` / `outlook-import` (a rep pressed
   * a button).
   */
  source: string | null;
  /** `[from, ...to]` as `persistEmail` wrote it: index 0 is the sender. */
  participants: string[];
  body: string;
}

/** Why a row is kept without asking. */
type KeepReason = "inbound" | "hand-imported";

/**
 * `null` when either address is missing. Unknown is undecided, never inbound: a row kept on missing
 * evidence is one nobody looks at again.
 */
export function direction(row: Omit<MissingRow, "body">): "in" | "out" | null {
  const way = mailDirection(row.participants[0], row.mailbox);
  return way === null ? null : way === "outbound" ? "out" : "in";
}

/**
 * Sent by the mailbox it was synced from is outbound, by anyone else inbound, unknown without both
 * addresses. `team` holds every address the team sends from (`teamSenders`): a message one rep sent and
 * copied another on is then outbound whichever mailbox is read first.
 */
export function mailDirection(
  sender: string | null | undefined,
  mailbox: string | null | undefined,
  team?: ReadonlyMap<string, unknown>,
): "inbound" | "outbound" | null {
  const from = sender?.trim().toLowerCase();
  const mine = mailbox?.trim().toLowerCase();
  if (!from) return null;
  if (from === mine || team?.has(from)) return "outbound";
  return mine || team ? "inbound" : null;
}

/** Null means ask a person. */
export function keepReason(row: Omit<MissingRow, "body">): KeepReason | null {
  if (direction(row) === "in") return "inbound";
  if (!isMailSync(row.source)) return "hand-imported";
  return null;
}

interface MissingCluster {
  contactId: string;
  userId: string;
  contactName: string;
  mailbox: string | null;
  /** Oldest first, so a draft's revisions read in order. */
  rows: MissingRow[];
}

interface MissingPlan {
  clusters: MissingCluster[];
  keep: Array<{ row: MissingRow; reason: KeepReason }>;
  /** Outbound rows the sync wrote: a person has to look at them. */
  decide: MissingRow[];
}

export function planMissingRetraction(rows: MissingRow[]): MissingPlan {
  const byContactAndMailbox = new Map<string, MissingRow[]>();
  for (const row of rows) {
    const key = `${row.contactId} ${row.userId}`;
    const list = byContactAndMailbox.get(key);
    if (list) list.push(row);
    else byContactAndMailbox.set(key, [row]);
  }

  const clusters: MissingCluster[] = [];
  const keep: MissingPlan["keep"] = [];
  const decide: MissingRow[] = [];

  for (const group of byContactAndMailbox.values()) {
    const sorted = [...group].sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime());
    const first = sorted[0];
    if (!first) continue;
    clusters.push({
      contactId: first.contactId,
      userId: first.userId,
      contactName: first.contactName,
      mailbox: first.mailbox,
      rows: sorted,
    });
    for (const row of sorted) {
      const reason = keepReason(row);
      if (reason) keep.push({ row, reason });
      else decide.push(row);
    }
  }

  return { clusters, keep, decide };
}

/** So a body preview cannot break the report. */
export function oneLine(text: string, cap: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > cap ? `${flat.slice(0, cap)}…` : flat;
}

/**
 * The explicit list of ledger rows to retract, or null for "whatever the other flags chose". Tested here
 * because it decides what is deleted from a production timeline.
 */
export function parseOnlyIds(argv: readonly string[]): Set<string> | null {
  const i = argv.indexOf("--only");
  const raw = i === -1 ? null : argv[i + 1];
  // A `--only` with no value must not take the next flag as an id.
  if (!raw || raw.startsWith("--")) return null;
  const ids = raw
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
  return ids.length ? new Set(ids) : null;
}
