import type { MailboxAfterRead, MailboxSecurity } from "@/lib/db/schema";

/** It never sends, answers or forwards. */
export interface MailboxConnection {
  host: string;
  /** The address the outbound guard vetted for `host`, which the connection dials (the name is kept for TLS). */
  address?: string;
  port: number;
  security: MailboxSecurity;
  username: string;
  password: string;
}

export interface MailboxMessage {
  uid: number;
  source: Uint8Array | string;
}

export interface MailboxFolder {
  uidValidity: number;
  uidNext: number;
  exists: number;
}

export interface MailboxSession {
  open(folder: string): Promise<MailboxFolder>;
  fetchAfter(after: number, limit: number): Promise<MailboxMessage[]>;
  /** No source is fetched. */
  sizesAfter(after: number, limit: number): Promise<Array<{ uid: number; size: number }>>;
  /** Whole, or only its first `maxBytes` where given. */
  sourceOf(folder: string, uid: number, maxBytes?: number): Promise<string>;
  /** Its `\Junk` special use, else a folder named Junk or Spam. */
  junkFolder(): Promise<string | null>;
  settle(uids: readonly number[], how: { afterRead: MailboxAfterRead; moveTo: string }): Promise<void>;
  search(folder: string, by: { name: string; value: string }): Promise<MailboxMessage[]>;
  /** Made if missing. */
  append(folder: string, source: string | Uint8Array): Promise<void>;
  close(): Promise<void>;
}

export interface MailboxPort {
  connect(conn: MailboxConnection): Promise<MailboxSession>;
}

export type MailboxFailure = "login" | "unreachable" | "tls" | "folder" | "protocol";

export class MailboxError extends Error {
  constructor(
    readonly failure: MailboxFailure,
    message: string,
  ) {
    super(message);
    this.name = "MailboxError";
  }
}
