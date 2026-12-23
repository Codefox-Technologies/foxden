import { and, eq, lt, ne, or } from "drizzle-orm";
import { newId } from "@/common/ids";
import { features } from "@/config/env";
import type { Db, DbOrTx } from "@/db/client";
import { dealPapers } from "@/db/schema";
import { recordActivity, writeAudit } from "@/modules/activities/service";
import { addBox, addSigner, createFromPdf, deleteDraft, getDocument, sendDocument, type CorsacResult } from "@/modules/integrations/corsac/client";
import { quoteKindOf } from "@/modules/paper/quote-kind";
import { reasonText } from "@/modules/paper/templates";
import { QuoteError, quoteWentOut } from "./quotes";
import { quoteLook } from "./quote-brand";
import { loadQuoteDocument } from "./quote-document";
import { quoteRecipients } from "./quote-mail";
import { renderQuotePdf } from "./quote-pdf";
import type { Translate } from "./quote-print";

/**
 * A quote sent to be signed in Corsac, with an acceptance page whose boxes the customer fills in. It is
 * one of the deal's papers (kind `quote_<number>`), so the webhook, the nightly check and the notices
 * follow it as they do an agreement. Signed, the quote is accepted (`acceptSignedQuote`).
 */

/** A try that never finished (the server stopped in the middle of one) is let go after this. */
const TRYING_MS = 5 * 60_000;

export const quoteSigning = (): boolean => features.corsacPaper() && features.quotePdf();

export async function sendQuoteToSign(
  db: Db,
  input: { quoteId: string; contactId: string; message?: string },
  sender: { id: string; name: string },
  t: Translate,
): Promise<{ to: string; name: string; emailed: boolean }> {
  if (!quoteSigning()) throw new QuoteError(t("sign.off"));
  const doc = await loadQuoteDocument(db, input.quoteId);
  if (!doc || doc.quote.quoteNo === null) throw new QuoteError(t("pdf.notFound"));
  const { quote } = doc;
  const quoteNo = doc.quote.quoteNo;
  if (quote.lines.length === 0) throw new QuoteError(t("mail.noLines"));
  if (quote.status === "accepted" || quote.status === "rejected") throw new QuoteError(t("mail.answered"));
  const to = (await quoteRecipients(db, quote.dealId)).find((p) => p.contactId === input.contactId);
  if (!to) throw new QuoteError(t("mail.nobody"));
  if (to.unsubscribed) throw new QuoteError(t("mail.unsubscribed", { name: to.name }));

  const paperId = await claim(db, { dealId: quote.dealId, quoteId: quote.id, quoteNo, contactId: to.contactId });
  if (!paperId) throw new QuoteError(t("sign.already"));

  const seller = (await quoteLook(db, doc.context)).name ?? "";
  const number = `${quote.quotePrefix}${quote.quoteNo}`;
  const words = { title: t("sign.title", { number, seller }), message: input.message?.trim() || t("sign.message", { name: to.firstName, sender: sender.name, seller }) };
  let documentId: string | null = null;
  let sent: { recipientId: string; emailed: boolean };
  try {
    const pdf = await renderQuotePdf(db, quote.id, t, { toSign: true });
    if (!pdf.ok) throw new QuoteError(t(`pdf.${pdf.key}`));
    const draft = took(await createFromPdf({ pdf: pdf.pdf, fileName: pdf.fileName, title: words.title, dealId: quote.dealId }));
    documentId = draft.id;
    const signer = took(await addSigner(draft.id, { name: to.name, email: to.email }));
    for (const box of pdf.boxes) took(await addBox(draft.id, signer.id, box));
    // Known before it goes out: a signature that comes back at once finds its quote.
    await db.update(dealPapers).set({ corsacDocumentId: draft.id, counterpartyRecipientId: signer.id, updatedAt: new Date() }).where(eq(dealPapers.id, paperId));
    sent = { recipientId: signer.id, emailed: await goesOut(draft.id, { emailSubject: words.title, emailMessage: words.message }) };
  } catch (err) {
    // The customer has nothing: the draft goes, and the quote is as it was.
    if (documentId) await deleteDraft(documentId);
    const error = err instanceof QuoteError ? err.message : t("sign.failed");
    await db.update(dealPapers).set({ status: "failed", error: error.slice(0, 500), corsacDocumentId: null, failedAt: new Date(), updatedAt: new Date() }).where(and(eq(dealPapers.id, paperId), eq(dealPapers.status, "preparing")));
    if (err instanceof QuoteError) throw err;
    console.error("[quotes] a quote could not be sent to be signed", err);
    throw new QuoteError(error);
  }

  const now = new Date();
  await db.transaction(async (tx) => {
    // Signed already, in the seconds this took: what Corsac said stands.
    await tx.update(dealPapers).set({ status: "sent", updatedAt: now }).where(and(eq(dealPapers.id, paperId), eq(dealPapers.status, "preparing")));
    await tx.update(dealPapers).set({ sentAt: now, sentBy: sender.id, error: null }).where(eq(dealPapers.id, paperId));
    await quoteWentOut(tx, { id: quote.id, dealId: quote.dealId }, "email");
    await recordActivity(tx, {
      kind: "system", subjectType: "deal", subjectId: quote.dealId, contactId: to.contactId, dealId: quote.dealId, actorUserId: sender.id,
      title: t("sign.timeline", { number, name: to.name }), occurredAt: now, payload: { source: "corsac", corsacDocumentId: documentId, quoteId: quote.id },
    });
    await writeAudit(tx, {
      actorUserId: sender.id, action: "quote.sent_to_sign", entityType: "deal", entityId: quote.dealId,
      after: { quoteId: quote.id, quoteNo: quote.quoteNo, contactId: to.contactId, corsacDocumentId: documentId },
    });
  });
  return { to: to.email, name: to.name, emailed: sent.emailed };
}

/** Corsac's answer, or its refusal as a sentence. */
function took<T>(result: CorsacResult<T>): T {
  if (result.ok) return result.value;
  throw new QuoteError(reasonText(result.reason, result.detail));
}

/** An answer that never came is asked about, since the customer may have it: only a draft is a failure. */
async function goesOut(documentId: string, mail: { emailSubject: string; emailMessage: string }): Promise<boolean> {
  const sent = await sendDocument(documentId, `quote-sign:${documentId}`, mail);
  if (sent.ok) return sent.value.emailed !== false;
  const now = sent.reason === "retry" ? await getDocument(documentId) : sent;
  if (now.ok && now.value.status !== "draft") return true;
  took(sent);
  return false;
}

/** The quote's row, taken for this try; null while it is out, signed, or being sent by somebody else. */
async function claim(db: Db, of: { dealId: string; quoteId: string; quoteNo: number; contactId: string }): Promise<string | null> {
  const now = new Date();
  const fresh = { status: "preparing" as const, proposalId: of.quoteId, contactId: of.contactId, corsacDocumentId: null, counterpartyRecipientId: null, error: null, failedAt: null, completedAt: null, sentAt: null, updatedAt: now };
  const [row] = await db
    .insert(dealPapers)
    .values({ id: newId("ppr"), dealId: of.dealId, kind: quoteKindOf(of.quoteNo), ...fresh })
    .onConflictDoUpdate({
      target: [dealPapers.dealId, dealPapers.kind],
      set: fresh,
      setWhere: and(ne(dealPapers.status, "sent"), ne(dealPapers.status, "completed"), or(ne(dealPapers.status, "preparing"), lt(dealPapers.updatedAt, new Date(now.getTime() - TRYING_MS)))),
    })
    .returning({ id: dealPapers.id });
  return row?.id ?? null;
}
