import type { QuoteValueQuestion } from "./deal-value";

/** Sent back with the move, so only the figure the person read is ever taken. */
export const quoteFigure = (question: Pick<QuoteValueQuestion, "totalCentimes" | "currency">) => `${question.totalCentimes} ${question.currency}`;
