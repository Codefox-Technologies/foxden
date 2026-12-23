import { eq } from "drizzle-orm";
import { MAIL_OFF_COPY } from "@codefox/shared/email/outcome.ts";
import { formatCentimes } from "@/common/money";
import type { Db, DbOrTx } from "@/db/client";
import { contacts, dealContacts, deals } from "@/db/schema";
import { writeAudit } from "@/modules/activities/service";
import { getSendingBrand } from "@/modules/brands/service";
import { features } from "@/config/env";
import { clientMail, type EmailBlock } from "@/modules/messaging/layout";
import { sendLetter } from "@/modules/messaging/letter";
import { quoteLook } from "./quote-brand";
import { loadQuoteDocument, quoteColumns, trimPercent, trimQuantity, type QuoteDocument } from "./quote-document";
import { renderQuotePdf } from "./quote-pdf";
import type { Translate } from "./quote-print";
import { QuoteError, quoteWentOut } from "./quotes";

/**
 * A quote sent by mail, to be read; one to be signed goes through Corsac (`quote-sign.ts`). The mail holds
 * the quote itself, with the PDF attached where the box prints one. Only a mail the service took marks the
 * quote sent.
 */

export interface QuoteRecipient {
  contactId: string;
  name: string;
  firstName: string;
  email: string;
  /** Shown, and refused, as every mail a person sends from here refuses them. */
  unsubscribed: boolean;
}

/** Who may be written to from the opportunity, main contact first, and nobody else. */
export async function quoteRecipients(db: DbOrTx, dealId: string): Promise<QuoteRecipient[]> {
  const facts = { contactId: contacts.id, firstName: contacts.firstName, lastName: contacts.lastName, email: contacts.email, emailUnsubscribedAt: contacts.emailUnsubscribedAt };
  const [[main], others] = await Promise.all([
    db
      .select(facts)
      .from(deals)
      .innerJoin(contacts, eq(contacts.id, deals.contactId))
      .where(eq(deals.id, dealId))
      .limit(1),
    db
      .select(facts)
      .from(dealContacts)
      .innerJoin(contacts, eq(contacts.id, dealContacts.contactId))
      .where(eq(dealContacts.dealId, dealId))
      .orderBy(dealContacts.createdAt),
  ]);
  const seen = new Set<string>();
  return [...(main ? [main] : []), ...others].flatMap((c) => {
    if (!c.email || seen.has(c.contactId)) return [];
    seen.add(c.contactId);
    return [{ contactId: c.contactId, name: `${c.firstName} ${c.lastName}`.trim() || c.email, firstName: c.firstName || c.lastName || c.email, email: c.email, unsubscribed: c.emailUnsubscribedAt !== null }];
  });
}

export function quoteMail(input: { doc: QuoteDocument; seller: string; message: string; sender: { name: string; email: string }; hasPdf: boolean; t: Translate }) {
  const { doc, seller, t } = input;
  const { quote, layout, taxLabel } = doc;
  const { rateOf, shows } = quoteColumns(doc);
  const money = (centimes: string) => formatCentimes(centimes, quote.currency, { padCents: true });
  const number = `${quote.quotePrefix}${quote.quoteNo}`;
  const lines = quote.lines.map((line): readonly [string, string] => {
    const quantity = shows("quantity") ? `${trimQuantity(line.quantity)} x ` : "";
    const details = [
      ...(shows("discount") && Number(line.discountPct) > 0 ? [t("mail.lessPct", { pct: trimPercent(line.discountPct) })] : []),
      ...(shows("tax") ? [`${taxLabel} ${rateOf(line.taxPct)}%`] : []),
    ];
    return [`${quantity}${line.description}${details.length ? ` (${details.join(", ")})` : ""}`, money(line.lineTotalCentimes)];
  });
  const totals: Array<readonly [string, string]> = [
    ...(quote.discountCentimes !== "0" ? [[t("discount", { pct: trimPercent(quote.discountPct) }), `-${money(quote.discountCentimes)}`] as const] : []),
    ...(quote.taxes.length ? [[t("net"), money(quote.totalCentimes)] as const] : []),
    ...quote.taxes.map((tax) => [`${taxLabel} ${trimPercent(tax.pct)}%`, money(tax.taxCentimes)] as const),
    [t("total"), money(quote.grandTotalCentimes)],
  ];
  const body: EmailBlock[] = [
    ...input.message.split(/(?:\r?\n){2,}/).map((part) => part.trim()).filter(Boolean),
    { rows: [...lines, ...totals], wrap: true },
    ...(layout.sections.includes("notes") && quote.notes ? [{ heading: t("notes") }, quote.notes] : []),
    ...(layout.sections.includes("terms") && layout.terms ? [{ heading: t("terms") }, layout.terms] : []),
    ...(input.hasPdf ? [{ note: t("mail.attached") }] : []),
  ];
  return {
    subject: quote.name === t("mail.heading", { number }) ? t("mail.subjectUnnamed", { number, seller }) : t("mail.subject", { number, seller, name: quote.name }),
    ...clientMail(seller, { title: t("mail.heading", { number }), body, footer: [t("mail.reply", input.sender)] }),
  };
}

export async function sendQuote(
  db: Db,
  input: { quoteId: string; contactId: string; message?: string },
  sender: { id: string; name: string; email: string },
  t: Translate,
): Promise<{ to: string; name: string }> {
  if (!features.email()) throw new QuoteError(MAIL_OFF_COPY);
  const doc = await loadQuoteDocument(db, input.quoteId);
  if (!doc || doc.quote.quoteNo === null) throw new QuoteError(t("pdf.notFound"));
  const { quote } = doc;
  if (quote.lines.length === 0) throw new QuoteError(t("mail.noLines"));
  if (quote.status === "accepted" || quote.status === "rejected") throw new QuoteError(t("mail.answered"));
  const people = await quoteRecipients(db, quote.dealId);
  const to = people.find((p) => p.contactId === input.contactId);
  if (!to) throw new QuoteError(t("mail.nobody"));
  if (to.unsubscribed) throw new QuoteError(t("mail.unsubscribed", { name: to.name }));
  const brandId = doc.context?.brandId;
  const brand = brandId ? await getSendingBrand(db, brandId) : null;
  // A pipeline always has a brand (both NOT NULL).
  if (!brand) throw new Error(`The brand of quote ${quote.id} is gone`);

  // A box that prints PDFs sends one with every quote; one it cannot print now is said, not left out.
  const pdf = features.quotePdf() ? await renderQuotePdf(db, quote.id, t, { asSent: true }) : null;
  if (pdf && !pdf.ok) throw new QuoteError(t(`pdf.${pdf.key}`));

  const seller = (await quoteLook(db, doc.context)).name ?? brand.name;
  const mail = quoteMail({ doc, seller, message: input.message?.trim() || t("mail.message", { name: to.firstName, sender: sender.name, seller }), sender, hasPdf: !!pdf, t });
  await sendLetter(
    db,
    {
      brand, to, dealId: quote.dealId, sender, mail,
      ...(pdf ? { attachments: [{ filename: pdf.fileName, content: pdf.pdf, contentType: "application/pdf" }] } : {}),
      words: { failed: t("mail.failed"), unrecorded: t("mail.unrecorded", { name: to.name }) },
      record: async (tx, emailMessageId) => {
        await quoteWentOut(tx, { id: quote.id, dealId: quote.dealId }, "email");
        await writeAudit(tx, {
          actorUserId: sender.id, action: "quote.sent", entityType: "deal", entityId: quote.dealId,
          after: { quoteId: quote.id, quoteNo: quote.quoteNo, contactId: to.contactId, emailMessageId },
        });
      },
    },
    QuoteError,
  );
  return { to: to.email, name: to.name };
}
