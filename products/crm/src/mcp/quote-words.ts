import { db } from "@/db/client";
import type { Translate } from "@/modules/proposals/quote-print";
import { getSettings } from "@/modules/settings/registry";

export const quoteWords = (): Promise<Translate> => wordsOf("quoteDocument");

/** Loaded on call: a tool that never writes to a customer needs none of it. */
export async function wordsOf(namespace: "quoteDocument" | "agreed"): Promise<Translate> {
  const [{ createTranslator }, messages, { renameMessages }] = await Promise.all([
    import("next-intl"),
    import("../../messages/en.json"),
    import("@/modules/leads/noun"),
  ]);
  return createTranslator({ locale: "en", messages: renameMessages(messages.default, await getSettings(db)), namespace }) as unknown as Translate;
}
