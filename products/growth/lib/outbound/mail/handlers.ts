import type { DbOrTx } from "@/lib/db/client";
import type { OutreachMessageRow } from "@/lib/db/schema";
import { applyOutreachMessage } from "../engine/apply";

/**
 * Called in the message's own transaction, once it is stored and classified. With no handler the message is kept as
 * it was stored, so nobody's answer is lost.
 */

export interface ReadOutreachMessage {
  row: OutreachMessageRow;
  enrolment: { id: string; sequenceId: string; contactId: string | null } | null;
  /** As read from the reply, else the engine's five business days. */
  returnsOn: Date | null;
}

export interface OutreachMessageHandler {
  apply(tx: DbOrTx, message: ReadOutreachMessage): Promise<void>;
}

export const OUTREACH_MESSAGE_HANDLER: OutreachMessageHandler = { apply: applyOutreachMessage };
