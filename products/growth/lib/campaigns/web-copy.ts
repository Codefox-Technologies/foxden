import { and, eq } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import { campaignRecipients, campaigns, contacts } from "@/lib/db/schema";
import { env } from "@/lib/config/env";
import { webCopyHtmlFor } from "./freeze";
import { readWebCopyToken } from "./tokens";

export const WEB_COPY_GONE = {
  title: "This copy is no longer available",
  description: "The email itself is still in your inbox if you kept it.",
} as const;

export const WEB_COPY_PREVIEW = {
  title: "This is a preview",
  description: "A reader's own copy of the email opens here.",
} as const;

/**
 * Null for a token this server did not sign, a reader whose row was skipped, an erased contact, or a campaign with no
 * frozen design.
 */
export async function webCopyFor(db: Db, token: string, baseUrl = env().BASE_URL): Promise<{ html: string } | null> {
  const parts = readWebCopyToken(token);
  if (!parts) return null;
  const [row] = await db
    .select({
      state: campaignRecipients.state,
      email: campaignRecipients.email,
      variant: campaignRecipients.variant,
      conditionsMet: campaignRecipients.conditionsMet,
      sentIn: campaignRecipients.language,
      frozen: campaigns.frozen,
      contact: { id: contacts.id, email: contacts.email, firstName: contacts.firstName, lastName: contacts.lastName, company: contacts.company, attributes: contacts.attributes, language: contacts.language },
    })
    .from(campaignRecipients)
    .innerJoin(campaigns, eq(campaigns.id, campaignRecipients.campaignId))
    .innerJoin(contacts, eq(contacts.id, campaignRecipients.contactId))
    .where(and(eq(campaignRecipients.campaignId, parts.campaignId), eq(campaignRecipients.contactId, parts.contactId)))
    .limit(1);
  if (!row || !row.frozen || row.state === "skipped" || row.email === "") return null;
  // In the language their copy was handed over in, kept on their row, whatever their language says now.
  const language = row.state === "queued" ? row.contact.language : row.sentIn;
  return { html: webCopyHtmlFor(parts.campaignId, row.frozen, { ...row.contact, language, attributes: row.contact.attributes ?? {} }, baseUrl, row.variant, row.conditionsMet) };
}
