import { and, desc, eq, inArray, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { enrolments, enrolmentSteps } from "@/lib/db/schema";

/**
 * In this order: a Message-ID Growth sent; the provider's thread of a first email from this mailbox; the sender's
 * address in a live enrolment, from this mailbox first; another of the person's addresses, as Fennec holds it. A
 * message that matches nothing is kept as `unmatched`, so nobody's answer is lost.
 */

export interface MatchInput {
  refs: readonly string[];
  providerThread: string | null;
  /** The sender, or a delivery report's recipient. */
  address: string | null;
}

export interface Matched {
  enrolmentId: string;
  sequenceId: string;
  contactId: string | null;
  stepRowId: string | null;
  mailboxId: string | null;
  how: "reference" | "thread" | "address" | "other_address";
}

/** The contact another of a person's addresses belongs to, as Fennec holds it, or null. */
export type OtherAddressOwner = (dbx: DbOrTx, address: string) => Promise<string | null>;
let otherAddressOwner: OtherAddressOwner = async () => null;
export function setOtherAddressOwner(fn: OtherAddressOwner | null): void {
  otherAddressOwner = fn ?? (async () => null);
}

const LIVE = ["waiting", "active", "paused"] as const;
const pick = { enrolmentId: enrolments.id, sequenceId: enrolments.sequenceId, contactId: enrolments.contactId, mailboxId: enrolments.mailboxId };

/** The read hands it In-Reply-To and at most 50 of each kind of reference (`REFS_READ`). */
const MAX_REFS = 101;

export async function matchMessage(dbx: DbOrTx, mailboxId: string, input: MatchInput): Promise<Matched | null> {
  const refs = [...new Set(input.refs.filter((r) => r.length <= 998))].slice(0, MAX_REFS);
  if (refs.length > 0) {
    const [step] = await dbx
      .select({ ...pick, stepRowId: enrolmentSteps.id })
      .from(enrolmentSteps)
      .innerJoin(enrolments, eq(enrolments.id, enrolmentSteps.enrolmentId))
      .where(inArray(enrolmentSteps.messageId, refs))
      .orderBy(desc(enrolmentSteps.createdAt))
      .limit(1);
    if (step) return { ...step, how: "reference" };
  }
  if (input.providerThread) {
    const [byThread] = await dbx
      .select(pick)
      .from(enrolments)
      .where(and(eq(enrolments.mailboxId, mailboxId), sql`${enrolments.thread}->>'provider_thread' = ${input.providerThread}`))
      .orderBy(desc(enrolments.createdAt))
      .limit(1);
    if (byThread) return { ...byThread, stepRowId: null, how: "thread" };
  }
  const address = input.address?.trim().toLowerCase();
  if (!address) return null;
  const [byAddress] = await dbx
    .select(pick)
    .from(enrolments)
    .where(and(eq(enrolments.address, address), inArray(enrolments.state, [...LIVE])))
    .orderBy(sql`(${enrolments.mailboxId} = ${mailboxId}) DESC`, desc(enrolments.createdAt))
    .limit(1);
  if (byAddress) return { ...byAddress, stepRowId: null, how: "address" };
  const contactId = await otherAddressOwner(dbx, address);
  if (!contactId) return null;
  const [byContact] = await dbx
    .select(pick)
    .from(enrolments)
    .where(and(eq(enrolments.contactId, contactId), inArray(enrolments.state, [...LIVE])))
    .orderBy(sql`(${enrolments.mailboxId} = ${mailboxId}) DESC`, desc(enrolments.createdAt))
    .limit(1);
  return byContact ? { ...byContact, stepRowId: null, how: "other_address" } : null;
}
