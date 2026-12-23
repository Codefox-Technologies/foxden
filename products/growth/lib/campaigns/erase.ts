import { sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";

/**
 * An erased contact's rows stay (a campaign's counts are what they were) but lose the address, what it clicked and
 * when, the provider's words (a bounce often quotes the address), the provider's message id and its conditions. Run
 * in the erase's transaction, so a send that claims the contact after the erase finds it gone.
 */
export async function forgetRecipient(tx: DbOrTx, contactId: string): Promise<void> {
  await tx.execute(sql`DELETE FROM email_events WHERE contact_id = ${contactId}`);
  await tx.execute(sql`
    UPDATE campaign_recipients SET
      email = '',
      clicked_links = '{}',
      -- Which of an email's conditions held for them says something about them (A1 DESIGN 13).
      conditions_met = '{}',
      -- A bounce's words often quote the address, and the message id joins the row to the provider's own log.
      failure = NULL,
      provider_message_id = NULL,
      first_opened_at = NULL, last_opened_at = NULL, first_clicked_at = NULL, last_clicked_at = NULL,
      state = CASE WHEN state = 'queued' THEN 'skipped' ELSE state END,
      skip_reason = CASE WHEN state = 'queued' THEN 'erased' ELSE skip_reason END,
      updated_at = now()
    WHERE contact_id = ${contactId}`);
}
