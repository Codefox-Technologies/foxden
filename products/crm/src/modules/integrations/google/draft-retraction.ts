/**
 * Sorting the Gmail rows that no longer resolve.
 *
 * `scripts/retract-synced-drafts.ts` asks Gmail whether each synced email is
 * still a draft. Most answer plainly. A minority 404, and those are the ones
 * that matter: a draft's message id is destroyed every time it is re-saved,
 * discarded or sent, so every pre-guard draft row now 404s rather than
 * answering "draft". They are the rows Bastian is still looking at, and the only
 * ones the script's default mode cannot touch.
 *
 * A 404 is genuinely undecidable from stored data — it could be a discarded
 * draft, a superseded revision of one, or a real message deleted out of that
 * mailbox. So this does not decide. It sorts: it rules out the rows that
 * certainly are not draft residue, clusters the rest the way a person would
 * read them, and leaves the judgement to whoever runs the script.
 *
 * The formatting lives in the script; the rules live here, where they can be
 * tested. Two rules, both conservative:
 *
 * - **Inbound is never ours.** A draft is something we wrote. If the sender is
 *   not the mailbox the row was synced from, the message came in.
 * - **A hand-import is not residue.** `gmail-import` rows were put on a
 *   timeline by a rep pressing a button, not by the background sync. The bug
 *   this lever exists for is the sync's.
 *
 * Everything else is "for a human to decide" — deliberately, because every
 * heuristic proposed for the real production set fails on it. The eight rows on
 * one contact that are plainly one mail retitled over and over each carry a
 * different subject, and two of the twenty-six read like genuine sends.
 */

import { isMailSync } from "@/modules/activities/sources";

export interface MissingRow {
  ledgerId: string;
  userId: string;
  contactId: string;
  contactName: string;
  /** The address of the mailbox this row was synced from, if the connection is still there. */
  mailbox: string | null;
  title: string;
  occurredAt: Date;
  /** `gmail-sync` / `outlook-sync` (the background sync) or `gmail-import` / `outlook-import` (a rep pressed a button). */
  source: string | null;
  /** `[from, ...to]` as `persistEmail` wrote it — index 0 is the sender. */
  participants: string[];
  body: string;
}

/** Why a row is being kept without asking. `null` means "ask". */
type KeepReason = "inbound" | "hand-imported";

/**
 * Which way the message went, from the sender against the synced mailbox.
 *
 * `null` when the row records neither — a disconnected mailbox has no address,
 * and a message with no participants has no sender. Unknown counts as
 * undecided, never as inbound: refusing to retract on missing evidence is the
 * safe direction, but so is refusing to KEEP on it, because a kept row is a row
 * nobody looks at again.
 *
 * Takes a body-less row: the settings list does not select the body, and
 * neither this rule nor {@link keepReason} reads it.
 */
export function direction(row: Omit<MissingRow, "body">): "in" | "out" | null {
  const way = mailDirection(row.participants[0], row.mailbox);
  return way === null ? null : way === "outbound" ? "out" : "in";
}

/**
 * The same rule for one message: sent by the mailbox it was synced from is
 * outbound, by anyone else inbound, and unknown without both addresses. The
 * Gmail sync stores it on each note as `direction`, and
 * `scripts/backfill-email-direction.ts` fills it in for the notes before that.
 *
 * `team`, when given, holds every address the team sends from (`teamSenders`):
 * a message one rep sent and copied another on is outbound in either mailbox,
 * whichever of them the sync reads first, and with the team known no mailbox
 * is needed to call anything else inbound.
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

/** The reason to keep a row without asking anyone, or null to ask. */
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
  /** Oldest first — a draft's revisions read as a sequence. */
  rows: MissingRow[];
}

interface MissingPlan {
  clusters: MissingCluster[];
  /** Ruled out by {@link keepReason}, with the reason. */
  keep: Array<{ row: MissingRow; reason: KeepReason }>;
  /** Outbound rows the sync wrote — the ones a person has to look at. */
  decide: MissingRow[];
}

/**
 * Group the 404s the way someone reading them would: one contact's mailbox at a
 * time, oldest first, so eight revisions of one mail appear as eight lines in
 * order rather than scattered through a flat list.
 */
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

/** One line, no runs of whitespace, capped — a body preview that cannot wreck the report. */
export function oneLine(text: string, cap: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > cap ? `${flat.slice(0, cap)}…` : flat;
}

/**
 * `--only gsi_a,gsi_b` — the explicit list of ledger rows to retract, or null
 * for "whatever the other flags chose".
 *
 * Parsed here rather than in the script because this is the flag that decides
 * what gets deleted from a production timeline, and a quiet
 * misparse — a missing value swallowing the next flag, a trailing comma
 * producing an empty id — is the kind of thing that only shows up once the rows
 * are gone.
 */
export function parseOnlyIds(argv: readonly string[]): Set<string> | null {
  const i = argv.indexOf("--only");
  const raw = i === -1 ? null : argv[i + 1];
  // A `--only` with no value must not eat the next flag and turn it into an id.
  if (!raw || raw.startsWith("--")) return null;
  const ids = raw
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
  return ids.length ? new Set(ids) : null;
}
