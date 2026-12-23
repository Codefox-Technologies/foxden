import type { DbOrTx, Tx } from "@/lib/db/client";
import type { SignupEvidence } from "@/lib/db/schema";
import { pagesSignupHooks } from "@/lib/pages/signup-hooks";
import { revenueSignupHooks } from "@/lib/revenue/signup-hooks";
import { blogSignupHooks } from "@/lib/blog/signup-hooks";
import { paidSignupHooks } from "@/lib/paid/signup-hooks";
import type { FormRow } from "./forms";

/** Each hook runs inside the sign-up's own transaction, so what it writes stands or falls with the sign-up. */
export interface SignupRecorded {
  form: FormRow;
  signupId: string;
  contactId: string;
  made: boolean;
  values: FormData;
  page: SignupEvidence["page"];
  externalRef: string | null;
  /**
   * The browser sent `Sec-GPC: 1` (Global Privacy Control) and the company treats it as a no (`honour_gpc`, on by
   * default): the paid area reads it as a no to ads.
   */
  gpc: boolean;
  now: Date;
}

export interface SignupAsking {
  form: FormRow;
  contactId: string;
  made: boolean;
  values: FormData;
  gpc: boolean;
  now: Date;
}

/**
 * That a sign-up carries something of the area's to record (so it is recorded even when every topic is already the
 * person's), and a reason it must be confirmed by email even on a form without confirmation.
 */
export interface SignupWants {
  record?: boolean;
  confirmBecause?: string | null;
}

export interface SignupConfirmed {
  signupId: string;
  now: Date;
  /**
   * The address's owner proved it: their press on the link of an email that names this sign-up, never a click in some
   * other email. False on a single opt-in sign-up: what an area keeps only on proof waits for `proven`, or ends with
   * `lapsed`.
   */
  proven: boolean;
  /** This sign-up made the contact (nothing of anyone else's was on it): what it typed may be kept at once. */
  made: boolean;
}

export interface SignupProof {
  signupId: string;
  now: Date;
}

export interface SignupHooks {
  /** It may also record what never waits, a no. */
  before?(tx: Tx, s: SignupAsking): Promise<SignupWants | void>;
  recorded?(tx: Tx, s: SignupRecorded): Promise<void>;
  /** A sign-up was confirmed: by its link (proven), or at once on a form without confirmation (not proven yet). */
  confirmed?(tx: Tx, s: SignupConfirmed): Promise<void>;
  /** A single opt-in sign-up was proven later: its address's owner pressed the link of the email that names it. */
  proven?(tx: Tx, s: SignupProof): Promise<void>;
  /**
   * A later post of the same address on the same form while this single opt-in sign-up's proof waits: what may wait
   * beside it, for the same link.
   */
  recordedAgain?(tx: Tx, s: SignupRecorded): Promise<void>;
  /** After `confirmed` on a single opt-in sign-up: whether something of the area's waits for its proof. */
  waiting?(dbx: DbOrTx, signupId: string): Promise<boolean>;
  /** A single opt-in sign-up's week ran out unproven: whatever waited for its proof goes. */
  lapsed?(tx: Tx, s: SignupProof): Promise<void>;
  mailLines?(dbx: DbOrTx, signupId: string): Promise<string[]>;
}

export const SIGNUP_HOOKS: Readonly<Record<"pages" | "revenue" | "blog" | "paid", SignupHooks>> = {
  pages: pagesSignupHooks,
  revenue: revenueSignupHooks,
  blog: blogSignupHooks,
  paid: paidSignupHooks,
};

export async function signupBefore(tx: Tx, s: SignupAsking): Promise<{ record: boolean; confirmBecause: string | null }> {
  let record = false;
  let confirmBecause: string | null = null;
  for (const hooks of Object.values(SIGNUP_HOOKS)) {
    const wants = await hooks.before?.(tx, s);
    if (wants?.record) record = true;
    confirmBecause ??= wants?.confirmBecause ?? null;
  }
  return { record, confirmBecause };
}

export async function signupMailLines(dbx: DbOrTx, signupId: string): Promise<string[]> {
  const lines: string[] = [];
  for (const hooks of Object.values(SIGNUP_HOOKS)) lines.push(...((await hooks.mailLines?.(dbx, signupId)) ?? []));
  return lines;
}

export async function signupRecorded(tx: Tx, s: SignupRecorded): Promise<void> {
  for (const hooks of Object.values(SIGNUP_HOOKS)) await hooks.recorded?.(tx, s);
}

export async function signupConfirmed(tx: Tx, s: SignupConfirmed): Promise<void> {
  for (const hooks of Object.values(SIGNUP_HOOKS)) await hooks.confirmed?.(tx, s);
}

export async function signupProven(tx: Tx, s: SignupProof): Promise<void> {
  for (const hooks of Object.values(SIGNUP_HOOKS)) await hooks.proven?.(tx, s);
}

export async function signupRecordedAgain(tx: Tx, s: SignupRecorded): Promise<void> {
  for (const hooks of Object.values(SIGNUP_HOOKS)) await hooks.recordedAgain?.(tx, s);
}

export async function signupWaiting(dbx: DbOrTx, signupId: string): Promise<boolean> {
  for (const hooks of Object.values(SIGNUP_HOOKS)) if (await hooks.waiting?.(dbx, signupId)) return true;
  return false;
}

export async function signupLapsed(tx: Tx, s: SignupProof): Promise<void> {
  for (const hooks of Object.values(SIGNUP_HOOKS)) await hooks.lapsed?.(tx, s);
}
