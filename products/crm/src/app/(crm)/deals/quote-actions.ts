"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/db/client";
import { requireUser } from "@/lib/session";
import { actionError, type ActionState } from "@codefox/shared/http/action";
import { addBundleToQuote, addQuoteLine, createQuote, removeQuoteLine, updateQuote, updateQuoteLine } from "@/modules/proposals/quotes";
import { getTranslations } from "next-intl/server";
import { readQuoteBesideValue, takeQuoteValue } from "@/modules/proposals/deal-value";
import { sendQuote } from "@/modules/proposals/quote-mail";
import { sendQuoteToSign } from "@/modules/proposals/quote-sign";
import type { Translate } from "@/modules/proposals/quote-print";
import { deleteProposal } from "@/modules/proposals/service";
import { quoteInputSchema, quoteLineInputSchema, quoteLineUpdateSchema, quoteUpdateSchema } from "@/modules/proposals/validation";

function revalidateQuote(dealId: string): void {
  revalidatePath(`/deals/${dealId}`);
  revalidatePath("/deals");
}

export async function createQuoteAction(
  dealId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const user = await requireUser();
  const parsed = quoteInputSchema.safeParse({
    name: String(formData.get("name") ?? "") || undefined,
    quoteDate: String(formData.get("quoteDate") ?? ""),
    priceListId: String(formData.get("priceListId") ?? "") || undefined,
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid input" };
  try {
    await db.transaction((tx) => createQuote(tx, { ...parsed.data, dealId }, user.id));
  } catch (err) {
    return actionError(err, "Could not start that quote.");
  }
  revalidateQuote(dealId);
  return {};
}

export async function addQuoteLineAction(
  dealId: string,
  quoteId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const user = await requireUser();
  const parsed = quoteLineInputSchema.safeParse({
    productId: String(formData.get("productId") ?? "") || undefined,
    description: String(formData.get("description") ?? "") || undefined,
    quantity: String(formData.get("quantity") ?? "") || undefined,
    unitPrice: String(formData.get("unitPrice") ?? "") || undefined,
    discountPct: String(formData.get("discountPct") ?? "") || undefined,
    taxPct: String(formData.get("taxPct") ?? "") || undefined,
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid input" };
  try {
    await db.transaction((tx) => addQuoteLine(tx, { ...parsed.data, quoteId }, user.id));
  } catch (err) {
    return actionError(err, "Could not add that line.");
  }
  revalidateQuote(dealId);
  return {};
}

export async function addBundleToQuoteAction(
  dealId: string,
  quoteId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const user = await requireUser();
  const bundleId = String(formData.get("bundleId") ?? "");
  if (!bundleId) return { error: "Pick a bundle." };
  let added = 0;
  let unpriced = 0;
  try {
    ({ added, unpriced } = await db.transaction((tx) =>
      addBundleToQuote(tx, { quoteId, bundleId }, user.id),
    ));
  } catch (err) {
    return actionError(err, "Could not add that bundle.");
  }
  revalidateQuote(dealId);
  // `addBundleToQuote` puts a member with no price on the quote at zero and hands back the count so somebody
  // is told: otherwise it reads as an item thrown in free. A count, not names, and useActionState keeps it
  // up until the next submit.
  return unpriced > 0
    ? {
        notice: `${unpriced} of these ${added} lines have no price on this list and were added at 0; set them before sending.`,
      }
    : {};
}

/** Inline edits: the value is positional and the answer is `{ error? }`, the contract `InlineEdit` expects. */
const QUOTE_LINE_FIELDS = ["description", "unit", "quantity", "unitPrice", "discountPct", "taxPct"] as const;
type QuoteLineField = (typeof QUOTE_LINE_FIELDS)[number];

export async function patchQuoteLineFieldAction(
  dealId: string,
  lineId: string,
  field: QuoteLineField,
  value: string,
): Promise<{ error?: string }> {
  const user = await requireUser();
  if (!QUOTE_LINE_FIELDS.includes(field)) return { error: "Unknown field" };
  const parsed = quoteLineUpdateSchema.safeParse({ [field]: value });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid input" };
  try {
    await db.transaction((tx) => updateQuoteLine(tx, lineId, parsed.data, user.id));
  } catch (err) {
    return actionError(err, "Could not save that.");
  }
  revalidateQuote(dealId);
  return {};
}

export async function patchQuoteFieldAction(
  dealId: string,
  quoteId: string,
  field: "name" | "quoteDate" | "status" | "discountPct" | "taxPct" | "notes",
  value: string,
): Promise<{ error?: string }> {
  const user = await requireUser();
  const parsed = quoteUpdateSchema.safeParse({ [field]: value });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid input" };
  try {
    await db.transaction((tx) => updateQuote(tx, quoteId, parsed.data, user.id));
  } catch (err) {
    return actionError(err, "Could not save that.");
  }
  revalidateQuote(dealId);
  return {};
}

export async function removeQuoteLineAction(dealId: string, lineId: string): Promise<void> {
  const user = await requireUser();
  await db.transaction((tx) => removeQuoteLine(tx, lineId, user.id));
  revalidateQuote(dealId);
}

/**
 * `deleteProposal` holds the draft-only rule and also takes uploaded documents, which every write in
 * `quotes.ts` refuses. An uploaded document's file is left on disk; nothing serves it once its row is
 * gone.
 */
export async function removeProposalAction(
  dealId: string,
  proposalId: string,
): Promise<ActionState> {
  const user = await requireUser();
  try {
    await db.transaction((tx) => deleteProposal(tx, proposalId, user.id));
  } catch (err) {
    // `deleteProposal`'s refusal is a sentence for the rep; thrown from a `Promise<void>` action it would
    // replace the page with an error.
    return actionError(err, "Could not remove that quote.");
  }
  revalidateQuote(dealId);
  return {};
}

/**
 * By mail to read (`sendQuote`) or to be signed (`sendQuoteToSign`). The answer names who it went to, or
 * says why it did not go.
 */
export async function sendQuoteAction(dealId: string, quoteId: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const user = await requireUser();
  const [t, tm] = await Promise.all([getTranslations("deals.page.quotes"), getTranslations("quoteDocument")]);
  const input = { quoteId, contactId: String(formData.get("contactId") ?? ""), message: String(formData.get("message") ?? "").slice(0, 5000) };
  const sender = { id: user.id, name: user.name, email: user.email };
  let notice: string;
  try {
    if (formData.get("how") === "sign") {
      const sent = await sendQuoteToSign(db, input, sender, tm as unknown as Translate);
      notice = t(sent.emailed ? "sentToSign" : "sentToSignNoMail", { name: sent.name });
    } else {
      notice = t("sent", await sendQuote(db, input, sender, tm as unknown as Translate));
    }
  } catch (err) {
    return actionError(err, t("sendFailed"));
  }
  revalidateQuote(dealId);
  return { notice };
}

/** The figure is read again here, never taken from the page. */
export async function takeQuoteValueAction(dealId: string): Promise<ActionState> {
  const user = await requireUser();
  try {
    await db.transaction(async (tx) => {
      const question = await readQuoteBesideValue(tx, dealId);
      if (question) await takeQuoteValue(tx, dealId, question, user.id);
    });
  } catch (err) {
    return actionError(err, "Could not change the value.");
  }
  revalidateQuote(dealId);
  return {};
}
