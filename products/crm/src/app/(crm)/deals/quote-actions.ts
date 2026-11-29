"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/db/client";
import { requireUser } from "@/lib/session";
import { actionError, type ActionState } from "@codefox/shared/http/action";
import { addBundleToQuote, addQuoteLine, createQuote, removeQuoteLine, updateQuote, updateQuoteLine } from "@/modules/proposals/quotes";
import { deleteProposal } from "@/modules/proposals/service";
import { quoteInputSchema, quoteLineInputSchema, quoteLineUpdateSchema, quoteUpdateSchema } from "@/modules/proposals/validation";

/** Everything a quote change is visible on: the deal page, and the board's value. */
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
  // `addBundleToQuote` puts a member the price list has no price for on the
  // quote at zero rather than dropping it, and hands back the count precisely
  // so somebody can say so. Thrown away here, the gap was only visible as a
  // "0.00" among four-figure lines — indistinguishable from an item genuinely
  // thrown in free — and the rep printed the document short.
  // ponytail: a count, not the product names, and useActionState keeps it up
  // until the next submit, so it lingers after the prices are filled in.
  // Naming the products means widening the service's return for little gain.
  return unpriced > 0
    ? {
        notice: `${unpriced} of these ${added} lines have no price on this list and were added at 0; set them before sending.`,
      }
    : {};
}

/**
 * The line and quote edits are inline, so they take the value positionally and
 * return `{ error? }` — the same contract `InlineEdit` expects everywhere else.
 */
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
 * Take a whole quote — or an uploaded proposal document — off the deal.
 *
 * `deleteProposal` rather than anything in `quotes.ts`, because the row that
 * most needs a way out is the uploaded one, and every quote write refuses those.
 * It is also where the draft-only rule lives, so this action and the MCP tool
 * cannot disagree about it; the panel simply does not draw the button on a
 * quote that has left draft.
 *
 * ponytail: an uploaded document's file is left on disk, per `deleteProposal`'s
 * own note — nothing serves it once the row naming it is gone.
 */
export async function removeProposalAction(
  dealId: string,
  proposalId: string,
): Promise<ActionState> {
  const user = await requireUser();
  try {
    await db.transaction((tx) => deleteProposal(tx, proposalId, user.id));
  } catch (err) {
    // `deleteProposal` refuses a quote past draft in a sentence written for the
    // rep reading it — "Only a draft quote can be removed. Mark it rejected
    // instead." A `Promise<void>` action has nowhere to put that, so it reached
    // the error boundary and replaced the deal page with "Something went wrong"
    // and a hex digest. The UI never draws this button on a quote past draft, so
    // the path needs a stale tab or an agent; it is still the difference between
    // a sentence and a wall.
    return actionError(err, "Could not remove that quote.");
  }
  revalidateQuote(dealId);
  return {};
}
