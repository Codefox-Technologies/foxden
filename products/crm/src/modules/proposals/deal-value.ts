import { eq } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { deals, pipelineStages } from "@/db/schema";
import { updateDeal } from "@/modules/deals/service";
import { listQuotesForDeal, type QuoteRow } from "./quotes";

/**
 * The quote's total and the opportunity's value are two figures a person typed, and the reports count the
 * opportunity's. Nothing here changes it by itself: it says when they differ, and a person chooses.
 */
export interface QuoteValueQuestion {
  quoteId: string;
  quoteNo: string;
  accepted: boolean;
  /** Before tax, which is what an opportunity's value counts. */
  totalCentimes: string;
  currency: string;
  /** The opportunity's value now; null when nobody set one. */
  valueCentimes: string | null;
  valueCurrency: string;
}

/** The newest accepted, else the newest sent, when it says another figure than the opportunity. */
export function quoteBesideValue(
  quotes: readonly Pick<QuoteRow, "id" | "quoteNo" | "quotePrefix" | "status" | "totalCentimes" | "currency" | "lines">[],
  deal: { valueCentimes: bigint | null; currency: string },
): QuoteValueQuestion | null {
  const built = quotes.filter((q) => q.quoteNo !== null && q.lines.length > 0).sort((a, b) => b.quoteNo! - a.quoteNo!);
  const quote = built.find((q) => q.status === "accepted") ?? built.find((q) => q.status === "sent");
  if (!quote) return null;
  if (deal.valueCentimes !== null && deal.valueCentimes.toString() === quote.totalCentimes && deal.currency === quote.currency) return null;
  return {
    quoteId: quote.id,
    quoteNo: `${quote.quotePrefix}${quote.quoteNo}`,
    accepted: quote.status === "accepted",
    totalCentimes: quote.totalCentimes,
    currency: quote.currency,
    valueCentimes: deal.valueCentimes?.toString() ?? null,
    valueCurrency: deal.currency,
  };
}

export async function readQuoteBesideValue(db: DbOrTx, dealId: string): Promise<QuoteValueQuestion | null> {
  const [deal] = await db.select({ valueCentimes: deals.valueCentimes, currency: deals.currency }).from(deals).where(eq(deals.id, dealId)).limit(1);
  return deal ? quoteBesideValue(await listQuotesForDeal(db, dealId), deal) : null;
}

/** Only a move that wins the opportunity counts its value. */
export async function quoteValueOnWin(db: DbOrTx, move: { dealId: string; toStageId: string }): Promise<QuoteValueQuestion | null> {
  const [stage] = await db.select({ isWon: pipelineStages.isWon }).from(pipelineStages).where(eq(pipelineStages.id, move.toStageId)).limit(1);
  return stage?.isWon ? readQuoteBesideValue(db, move.dealId) : null;
}

/** The opportunity takes the quote's total and its currency, as an edit of theirs. */
export async function takeQuoteValue(tx: DbOrTx, dealId: string, question: QuoteValueQuestion, actorUserId: string): Promise<void> {
  const digits = question.totalCentimes.padStart(3, "0");
  await updateDeal(tx, dealId, { value: `${digits.slice(0, -2)}.${digits.slice(-2)}`, ...(question.currency === question.valueCurrency ? {} : { currency: question.currency }) }, actorUserId);
}
