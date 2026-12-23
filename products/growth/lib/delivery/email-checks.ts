import type { EmailCheck } from "@/lib/design/checks";

/** It never blocks. The sender's domain is left to the domain rule, which already says it. */
const spamAdvice: EmailCheck = async (dbx, input) => {
  const { checkSpam } = await import("./spam/check");
  const found = await checkSpam(dbx, { document: input.document, subject: input.subject, senderId: null });
  return { blocking: [], advice: (found?.findings ?? []).filter((f) => f.points > 1 && f.rule !== "domain.failing").map((f) => `Spam check: ${f.words}`) };
};

export const deliveryEmailChecks: readonly EmailCheck[] = [spamAdvice];
