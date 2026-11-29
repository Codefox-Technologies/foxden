import { createTranslator } from "next-intl";
import messages from "../../messages/en.json";
import { renameMessages, type RecordNouns } from "@/modules/leads/noun";

type Values = Record<string, string | number | Date>;

/**
 * The message catalogue for words written outside a page: pop-ups the worker
 * sends, mail (INT-12, PART-19, the configuration plan's Day 6), the page names
 * an agent reads (get_sidebar_layout). The same
 * `messages/en.json` the pages read, renamed to the instance's words for its
 * records as `i18n/request.ts` renames it per request, so a pop-up and a page
 * never call a lead two different things. One language, as the app has.
 */
export function catalogue(namespace: "popups" | "portalMail" | "nav", nouns: RecordNouns): (key: string, values?: Values) => string {
  const t = createTranslator({ locale: "en", messages: renameMessages(messages, nouns), namespace });
  return (key, values) => (t as unknown as (k: string, v?: Values) => string)(key, values);
}
