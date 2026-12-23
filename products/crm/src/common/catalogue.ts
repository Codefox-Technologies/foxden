import { createTranslator } from "next-intl";
import messages from "../../messages/en.json";
import { renameMessages, type RecordNouns } from "@/modules/leads/noun";

type Values = Record<string, string | number | Date>;

/**
 * For words written outside a page. The same `messages/en.json` the pages read, renamed to the instance's
 * words as `i18n/request.ts` does, so a pop-up and a page never call a lead two different things.
 */
export function catalogue(namespace: "popups" | "portalMail" | "nav", nouns: RecordNouns): (key: string, values?: Values) => string {
  const t = createTranslator({ locale: "en", messages: renameMessages(messages, nouns), namespace });
  return (key, values) => (t as unknown as (k: string, v?: Values) => string)(key, values);
}
