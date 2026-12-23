import { and, eq, sql } from "drizzle-orm";
import { isEmail, normalizeEmail } from "@/lib/audience/email";
import type { DbOrTx } from "@/lib/db/client";
import { campaignRecipients, contacts, formSignups, testSends } from "@/lib/db/schema";
import { readRef, type MailRef } from "../ref";
import type { MailboxItem } from "./classify";

/**
 * Anyone can send mail to a bounce address, so a report counts against an address only when the headers it returns
 * carry Growth's signed reference AND the address that bounced is the one that message went to (`message`).
 * `address_only`: no valid reference, or one for another address (a forward), for an address Growth has mailed: a
 * soft bounce at most, and no row moves.
 */
export type MailboxMatch = { matched: "message"; ref: MailRef; raw: string } | { matched: "address_only" | "none"; ref: null; raw: null };

export interface MatchLookup {
  addressOf(ref: MailRef): Promise<string | null>;
  mailed(address: string): Promise<boolean>;
}

export function firstRef(refs: readonly string[]): { ref: MailRef; raw: string } | null {
  for (const raw of refs) {
    const ref = readRef(raw);
    if (ref) return { ref, raw: raw.trim().replace(/^<|>$/g, "").split("@")[0]! };
  }
  return null;
}

export async function matchItem(item: Pick<MailboxItem, "recipient" | "refs">, lookup: MatchLookup): Promise<MailboxMatch> {
  const recipient = item.recipient && isEmail(item.recipient) ? normalizeEmail(item.recipient) : null;
  const found = firstRef(item.refs);
  if (found && recipient) {
    const to = await lookup.addressOf(found.ref);
    if (to && normalizeEmail(to) === recipient) return { matched: "message", ref: found.ref, raw: found.raw };
  }
  if (recipient && (await lookup.mailed(recipient))) return { matched: "address_only", ref: null, raw: null };
  return { matched: "none", ref: null, raw: null };
}

export function dbLookup(dbx: DbOrTx): MatchLookup {
  return {
    async addressOf(ref) {
      if (ref.kind === "c") {
        const [r] = await dbx.select({ email: campaignRecipients.email }).from(campaignRecipients).where(and(eq(campaignRecipients.campaignId, ref.a), eq(campaignRecipients.contactId, ref.b))).limit(1);
        return r?.email ?? null;
      }
      if (ref.kind === "t") {
        const [t] = await dbx.select({ email: testSends.toEmail }).from(testSends).where(eq(testSends.id, ref.a)).limit(1);
        return t?.email ?? null;
      }
      const [s] = await dbx.select({ email: contacts.email }).from(formSignups).innerJoin(contacts, eq(contacts.id, formSignups.contactId)).where(eq(formSignups.id, ref.a)).limit(1);
      return s?.email ?? null;
    },
    // Through indexes, never a scan of every recipient's address: strangers choose how many unsigned reports a read asks
    // this for.
    async mailed(address) {
      const [hit] = (await dbx.execute(sql`
        SELECT 1 AS hit WHERE EXISTS (SELECT 1 FROM contacts c JOIN campaign_recipients r ON r.contact_id = c.id WHERE c.normalized_email = ${address})
           OR EXISTS (SELECT 1 FROM test_sends WHERE lower(to_email) = ${address})
           OR EXISTS (SELECT 1 FROM form_signups s JOIN contacts c ON c.id = s.contact_id WHERE c.normalized_email = ${address} AND s.mails_sent > 0)`)) as unknown as Array<{ hit: number }>;
      return Boolean(hit);
    },
  };
}
