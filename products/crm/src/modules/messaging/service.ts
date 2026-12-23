import { and, eq } from "drizzle-orm";
import { newId } from "@/common/ids";
import type { DbOrTx } from "@/db/client";
import {
  companies,
  contacts,
  deals,
  emailMessages,
  emailTemplates,
} from "@/db/schema";
import { recordActivity, trackEvent } from "@/modules/activities/service";
import { enqueueJob } from "@/modules/jobs/service";
import { moveLeadForEmail } from "@/modules/leads/outreach";
import { getSendingBrand } from "@/modules/brands/service";
import { renderHtmlTemplate, renderTemplate, type TemplateVars } from "./render";
import { unsubscribeUrl } from "./unsubscribe";
import { DEN } from "@codefox/shared/email/brand-tokens.ts";

async function resolveTemplate(db: DbOrTx, brandId: string, slug: string) {
  const rows = await db
    .select()
    .from(emailTemplates)
    .where(
      and(
        eq(emailTemplates.brandId, brandId),
        eq(emailTemplates.slug, slug),
        eq(emailTemplates.language, "en"),
        eq(emailTemplates.isActive, true),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

/**
 * Visible opt-out on every templated body: a recipient who cannot find a link marks the mail as spam. The
 * URL is ours (APP_ORIGIN and a derived token), never user-supplied, so it is interpolated unescaped.
 */
function unsubscribeFooterHtml(url: string): string {
  return (
    `<p style="margin:24px 0 0;padding-top:12px;border-top:1px solid ${DEN.border};` +
    `font-size:12px;line-height:1.5;color:${DEN.muted}">` +
    `<a href="${url}" style="color:${DEN.muted}">Unsubscribe from these emails</a></p>`
  );
}

interface QueueEmailInput {
  brandId: string;
  contactId: string;
  dealId?: string | null;
  templateSlug: string;
}

/**
 * The send job is enqueued in the same transaction. Returns null, and does nothing, when the contact has
 * no email address, has unsubscribed, or the template is missing. The footer is appended here, not at send
 * time, so the stored body is exactly what the recipient got.
 */
export async function queueTemplateEmail(
  tx: DbOrTx,
  input: QueueEmailInput,
): Promise<string | null> {
  const contact = (
    await tx.select().from(contacts).where(eq(contacts.id, input.contactId)).limit(1)
  )[0];
  if (!contact?.email) return null;
  // A hard stop, checked at queue time.
  if (contact.emailUnsubscribedAt) return null;

  // With the company's name from Admin, so {{brandName}} is not the installer's placeholder.
  const brand = await getSendingBrand(tx, input.brandId);
  if (!brand) return null;

  const template = await resolveTemplate(tx, input.brandId, input.templateSlug);
  if (!template) return null;

  let companyName = "";
  if (contact.companyId) {
    const company = (
      await tx.select().from(companies).where(eq(companies.id, contact.companyId)).limit(1)
    )[0];
    companyName = company?.name ?? "";
  }

  let dealTitle = "";
  if (input.dealId) {
    const deal = (
      await tx.select().from(deals).where(eq(deals.id, input.dealId)).limit(1)
    )[0];
    dealTitle = deal?.title ?? "";
  }

  const vars: TemplateVars = {
    firstName: contact.firstName,
    lastName: contact.lastName,
    fullName: `${contact.firstName} ${contact.lastName}`.trim(),
    companyName,
    dealTitle,
    brandName: brand.name,
    senderName: brand.fromName ?? brand.name,
  };

  const id = newId("eml");
  const optOut = unsubscribeUrl(input.contactId);
  // Unset, the message goes out HTML-only.
  const bodyText = template.bodyText
    ? `${renderTemplate(template.bodyText, vars)}\n\n--\nUnsubscribe: ${optOut}`
    : null;

  await tx.insert(emailMessages).values({
    id,
    brandId: input.brandId,
    contactId: input.contactId,
    dealId: input.dealId ?? null,
    templateId: template.id,
    toEmail: contact.email,
    subject: renderTemplate(template.subject, vars),
    bodyHtml: renderHtmlTemplate(template.bodyHtml, vars) + unsubscribeFooterHtml(optOut),
    bodyText,
    status: "queued",
  });

  await enqueueJob(
    tx,
    "email.send",
    { emailMessageId: id },
    { idempotencyKey: `email-send:${id}` },
  );
  return id;
}

/**
 * Called only once the mail service has taken the mail. An email sent to a lead's person is an outreach
 * attempt (`moveLeadForEmail`).
 */
export async function markEmailSent(
  tx: DbOrTx,
  emailMessageId: string,
  resendId: string | null,
  actorUserId: string | null = null,
): Promise<void> {
  const msg = (
    await tx.select().from(emailMessages).where(eq(emailMessages.id, emailMessageId)).limit(1)
  )[0];
  if (!msg) return;
  const sentAt = new Date();
  await tx
    .update(emailMessages)
    .set({ status: "sent", resendId, sentAt })
    .where(eq(emailMessages.id, emailMessageId));
  const activityId = await recordActivity(tx, {
    kind: "email_sent",
    subjectType: msg.dealId ? "deal" : "contact",
    subjectId: msg.dealId ?? msg.contactId,
    contactId: msg.contactId,
    dealId: msg.dealId,
    actorUserId,
    title: `Email sent: ${msg.subject}`,
    payload: { emailMessageId, toEmail: msg.toEmail },
  });
  await moveLeadForEmail(tx, {
    contactId: msg.contactId,
    activityId,
    at: sentAt,
    actorUserId,
    cause: "Email sent",
    source: "email-sent",
  });
  await trackEvent(tx, "email_sent", {
    brandId: msg.brandId,
    contactId: msg.contactId,
    dealId: msg.dealId,
  });
}

export async function markEmailFailed(
  tx: DbOrTx,
  emailMessageId: string,
  error: string,
): Promise<void> {
  await tx
    .update(emailMessages)
    .set({ status: "failed", error: error.slice(0, 2000) })
    .where(eq(emailMessages.id, emailMessageId));
}

type ResendEventType =
  | "email.delivered"
  | "email.opened"
  | "email.clicked"
  | "email.bounced";

/** bounced and failed are terminal (5). */
const EMAIL_STATUS_RANK: Record<string, number> = {
  queued: 0,
  sent: 1,
  delivered: 2,
  opened: 3,
  clicked: 4,
  bounced: 5,
  failed: 5,
};

/** Webhook events can arrive out of order, so a late "delivered" must not overwrite a recorded "clicked". */
function higherEmailStatus(current: string, incoming: string): string {
  return (EMAIL_STATUS_RANK[incoming] ?? 0) >= (EMAIL_STATUS_RANK[current] ?? 0)
    ? incoming
    : current;
}

export async function applyEmailEvent(
  tx: DbOrTx,
  resendId: string,
  eventType: ResendEventType,
  occurredAt: Date,
): Promise<boolean> {
  const msg = (
    await tx.select().from(emailMessages).where(eq(emailMessages.resendId, resendId)).limit(1)
  )[0];
  if (!msg) return false;

  const patchByEvent = {
    "email.delivered": { status: "delivered", deliveredAt: occurredAt },
    "email.opened": { status: "opened", openedAt: occurredAt },
    "email.clicked": { status: "clicked", clickedAt: occurredAt },
    "email.bounced": { status: "bounced", bouncedAt: occurredAt },
  } as const;

  // Never downgrade a richer status (clicked > opened > delivered).
  const patch = patchByEvent[eventType];
  const next =
    higherEmailStatus(msg.status, patch.status) === patch.status
      ? patch
      : { ...patch, status: msg.status };

  await tx.update(emailMessages).set(next).where(eq(emailMessages.id, msg.id));

  if (eventType !== "email.delivered") {
    const label = eventType.replace("email.", "");
    await recordActivity(tx, {
      kind: "email_event",
      subjectType: msg.dealId ? "deal" : "contact",
      subjectId: msg.dealId ?? msg.contactId,
      contactId: msg.contactId,
      dealId: msg.dealId,
      title: `Email ${label}: ${msg.subject}`,
      occurredAt,
    });
    const analytics = {
      "email.opened": "email_opened",
      "email.clicked": "email_clicked",
      "email.bounced": "email_bounced",
    } as const;
    await trackEvent(tx, analytics[eventType], {
      brandId: msg.brandId,
      contactId: msg.contactId,
      dealId: msg.dealId,
    });
    const trigger = {
      "email.opened": "email_opened",
      "email.clicked": "email_clicked",
      "email.bounced": "email_bounced",
    } as const;
    await enqueueJob(tx, "automation.evaluate", {
      trigger: trigger[eventType],
      contactId: msg.contactId,
      dealId: msg.dealId,
      brandId: msg.brandId,
      emailMessageId: msg.id,
    });
  }
  return true;
}
