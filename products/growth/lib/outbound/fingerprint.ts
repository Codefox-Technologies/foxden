import { createHash } from "node:crypto";
import { stable } from "@/lib/campaigns/fingerprint";
import type { EnrolmentFrozen } from "@/lib/db/schema";
import type { SequenceDefinition } from "./definition";
import type { Basis } from "./rules/decide";

/**
 * A release names the print it was drawn with and is refused when the thing no longer has it. Each print takes only
 * the parts that change what goes: a name, a description, a daily limit, a note or who asked never moves one.
 */

const hash = (seen: unknown): string => createHash("sha256").update(stable(seen)).digest("base64url").slice(0, 22);

/** A sequence's name, description, daily limit and time zone are not in it. */
export function versionPrint(definition: SequenceDefinition): string {
  return hash({ definition });
}

/** Exactly as the review panel draws it. */
export interface EnrolmentSeen {
  contactId: string | null;
  address: string | null;
  mailboxId: string | null;
  /** At the moment of release. */
  versionPrint: string;
  /** The one ask may go instead of the first electronic step. */
  decision: "allowed" | "ask_once";
  basis: Basis;
  frozen: EnrolmentFrozen;
}

/** Anything that changes what would go makes it stale. */
export function enrolmentPrint(e: EnrolmentSeen): string {
  const f = e.frozen;
  return hash({
    contact: e.contactId,
    address: e.address,
    mailbox: e.mailboxId,
    version: e.versionPrint,
    decision: e.decision,
    basis: e.basis,
    sender: f.sender_name ?? null,
    signature: f.signature ?? null,
    reason: f.reason ?? null,
    lines: f.lines ?? {},
    variants: f.variants ?? {},
    booking: f.booking_link ?? null,
    foot: f.foot ?? null,
  });
}

/**
 * The sorted pairs of enrolment id and print, as drawn. Someone added after the panel was drawn is not in it, so a
 * release of all never lets them in.
 */
export function askPrint(pairs: ReadonlyArray<{ id: string; print: string }>): string {
  const sorted = [...pairs].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).map((p) => [p.id, p.print]);
  return hash({ batch: sorted });
}

export interface ReplySeen {
  text: string;
  mailboxId: string;
  /** Lower case. */
  to: string;
  /** The Message-ID of the message it answers. */
  inReplyTo: string;
}

export function replyPrint(r: ReplySeen): string {
  return hash({ text: r.text, mailbox: r.mailboxId, to: r.to, answers: r.inReplyTo });
}
