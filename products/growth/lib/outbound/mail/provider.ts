import type { OutreachMailboxProvider, OutreachSyncCursor } from "@/lib/db/schema";

/** The one door to an outreach mailbox. Outreach never sends through a campaign's mail service. */

export interface SentMessage {
  providerId: string;
  threadId: string | null;
}

/** Above this only the headers and the first text part are fetched, so an attachment never comes into memory. */
export const READ_WHOLE_BYTES = 1_000_000;

/** Its source is fetched only when `load` is called, one message at a time. */
export interface ReadMessage {
  providerId: string;
  threadId: string | null;
  /** Taken only when it answers mail this mailbox sent. */
  junk?: boolean;
  /** Null when the message is gone: it is skipped. */
  load(): Promise<string | null>;
}

export interface ReadResult {
  messages: ReadMessage[];
  /** Stored only once what was read has committed. */
  cursor: OutreachSyncCursor;
  /** A new UIDVALIDITY: the read started again from its end, and says so. */
  renumbered: boolean;
  /** Ends what the read kept open for `load` (an IMAP session); called once every message is taken. */
  done?(): Promise<void>;
}

export interface MailboxProvider {
  /** Its headers kept; `threadId` puts a follow-up in the first email's thread. */
  send(raw: string, ids: { messageId: string; threadId?: string | null }): Promise<SentMessage>;
  /** How a send in doubt is settled, never by sending again blind. */
  findSent(messageId: string): Promise<SentMessage | null>;
  /** Oldest first; a null cursor starts from now. */
  readSince(cursor: OutreachSyncCursor | null, limit?: number): Promise<ReadResult>;
  /** A refusal is an `OutreachMailError`. */
  verify(): Promise<void>;
}

/**
 * The kinds the engine decides from:
 * - `setup`: it cannot be used here at all;
 * - `login`: the sign-in was refused, or the token revoked (the mailbox pauses with `connection`);
 * - `unreachable`: nothing was handed over;
 * - `unclear`: it may or may not have taken the message: look in Sent, never resend blind;
 * - `blocked`: an authentication or policy block (the mailbox pauses);
 * - `recipient`: the recipient was rejected (5.1.1: the person stops, the address goes on do-not-mail);
 * - `rate`: a rate limit (the step stays due for later).
 */
export type OutreachMailFailure = "setup" | "login" | "unreachable" | "unclear" | "blocked" | "recipient" | "rate";

export class OutreachMailError extends Error {
  constructor(
    readonly failure: OutreachMailFailure,
    message: string,
    /** Where it gave one (`5.7.1`, `550 5.7.515`). */
    readonly status: string | null = null,
  ) {
    super(message);
    this.name = "OutreachMailError";
  }
}

export interface MailboxRef {
  id: string;
  address: string;
  provider: OutreachMailboxProvider;
  secretBox?: string | null;
}
