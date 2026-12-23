import type { Refused } from "@/lib/access/manage";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx, Tx } from "@/lib/db/client";
import type { Via } from "@/lib/outward/hold";

export type Json = string | number | boolean | null | readonly Json[] | { readonly [key: string]: Json };

export interface PersonSubject {
  mailboxes: readonly string[];
  contactIds: readonly string[];
  handles: readonly string[];
}

/**
 * The subject's contacts an erase leaves, because Fennec manages them (erased there): their ids and exact addresses.
 * What is tied to them stays with them (`notLeft` in `people/kit.ts`).
 */
export interface LeftContacts {
  contactIds: readonly string[];
  addresses: readonly string[];
}

export interface PersonData {
  /** Null when it holds nothing of them. */
  find(dbx: DbOrTx, subject: PersonSubject): Promise<{ title: string; count: number; from: Date | null; to: Date | null; stays?: number } | null>;
  /**
   * Its rows for the person's file, a page at a time from a cursor (never everything in memory), each with its `kind`
   * and `at`; `limit` may be ignored.
   */
  export(dbx: DbOrTx, subject: PersonSubject, cursor: string | null, limit?: number): Promise<{ rows: ReadonlyArray<Record<string, Json>>; next: string | null }>;
  /**
   * What it erases beyond the contact's own erase, in the erase's transaction: how many rows, and what must happen once
   * the erase commits (a document voided in another product). What is tied to a contact the erase leaves (`left`)
   * stays.
   */
  erase?(tx: Tx, subject: PersonSubject, left: LeftContacts): Promise<number | { erased: number; after?: (db: Db) => Promise<unknown> }>;
  outside?(dbx: DbOrTx, subject: PersonSubject): Promise<string[]>;
  /** Each its area's own act, never held, writing its own entry. */
  stops?: readonly PersonStop[];
}

export interface PersonStop {
  key: string;
  label: string;
  done: string;
  applies(dbx: DbOrTx, subject: PersonSubject): Promise<boolean>;
  /** `email` is the address the person gave. */
  run(db: Db, by: User, subject: PersonSubject, opts: { via: Via; email: string }): Promise<Refused | void>;
}
