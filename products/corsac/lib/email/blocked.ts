import { and, eq, inArray, sql } from "drizzle-orm";
import { bounceKind } from "@codefox/shared/email/provider-reports.ts";
import { recordAdminEvent } from "@/lib/auth/agents";
import type { DbOrTx } from "@/lib/db/client";
import { emailBounces, recipients } from "@/lib/db/schema";
import { InvalidStateError } from "@/lib/documents/errors";

/**
 * A bounce blocks its address unless the provider called it temporary; a kind it did not name counts as
 * permanent. Whoever can act on a document can allow a bounced address again, but never one that complained:
 * that is the reader's own refusal.
 */
export type EmailBlock = "bounced" | "complaint";

const COMPLAINT = "complaint";

const blockOf = (bounceType: string | null): EmailBlock | null =>
  bounceType === COMPLAINT ? "complaint" : bounceKind(bounceType) === "soft" ? null : "bounced";

/** Keyed by lowercased address. */
export async function emailBlocks(dbx: DbOrTx, emails: string[]): Promise<Map<string, EmailBlock>> {
  if (emails.length === 0) return new Map();
  const rows = await dbx
    .select({ email: emailBounces.email, bounceType: emailBounces.bounceType })
    .from(emailBounces)
    .where(inArray(emailBounces.email, [...new Set(emails.map((e) => e.toLowerCase()))]));
  return new Map(rows.flatMap((r) => {
    const block = blockOf(r.bounceType);
    return block ? [[r.email, block] as const] : [];
  }));
}

export async function emailBlockFor(dbx: DbOrTx, email: string): Promise<EmailBlock | null> {
  return (await emailBlocks(dbx, [email])).get(email.toLowerCase()) ?? null;
}

/** A later bounce never replaces a complaint, nor a temporary one a permanent one. */
export async function recordBounce(dbx: DbOrTx, addresses: string[], bounceType: string | null): Promise<void> {
  const now = new Date();
  const keep =
    bounceType === COMPLAINT
      ? sql`false`
      : bounceKind(bounceType) === "soft"
        ? sql`true`
        : sql`${emailBounces.bounceType} is not distinct from ${COMPLAINT}`;
  for (const addr of addresses) {
    await dbx
      .insert(emailBounces)
      .values({ email: addr.toLowerCase(), bounceType, lastBounceAt: now })
      .onConflictDoUpdate({
        target: emailBounces.email,
        set: { bounceType: sql`case when ${keep} then ${emailBounces.bounceType} else ${bounceType}::text end`, lastBounceAt: now },
      });
  }
}

export function blockedWords(email: string, block: EmailBlock): string {
  return block === "complaint"
    ? `Nothing was sent: ${email} reported an earlier email as spam, so Corsac no longer writes to it. Reach them another way`
    : `Nothing was sent: an earlier email to ${email} bounced, so Corsac no longer writes to it. If the address works now, allow it again, then resend`;
}

/**
 * A second call changes nothing. `admin_events` records the recipient's id, not the address, which would
 * outlive a request to erase it.
 */
export async function allowRecipientAddress(dbx: DbOrTx, recipientId: string, by: string): Promise<void> {
  await dbx.transaction(async (tx) => {
    const [rcp] = await tx
      .select({ email: recipients.email, documentId: recipients.documentId })
      .from(recipients)
      .where(eq(recipients.id, recipientId))
      .limit(1);
    if (!rcp) throw new InvalidStateError(`recipient not found: ${recipientId}`);
    const email = rcp.email.toLowerCase();
    // One statement decides and clears, so a complaint that arrives meanwhile is never the row it removes.
    const cleared = await tx
      .delete(emailBounces)
      .where(and(eq(emailBounces.email, email), sql`${emailBounces.bounceType} is distinct from ${COMPLAINT}`))
      .returning({ bounceType: emailBounces.bounceType });
    if ((await emailBlockFor(tx, email)) === "complaint")
      throw new InvalidStateError(`${rcp.email} reported an earlier email as spam, so it cannot be allowed again here. Reach them another way`);
    if (cleared.length === 0) return;
    await recordAdminEvent(tx, {
      actorUserId: by,
      action: "document.recipient_email_allowed",
      subjectId: rcp.documentId,
      detail: { recipientId, bounceType: cleared[0]!.bounceType },
    });
  });
}
