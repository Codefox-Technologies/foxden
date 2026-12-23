import { cookies } from "next/headers";
import { getRequestConfig } from "next-intl/server";
import { db } from "@/db/client";
import { DEFAULT_LEAD_NOUN, renameMessages, type RecordNouns } from "@/modules/leads/noun";
import { getSettings } from "@/modules/settings/registry";

export const LOCALES = ["en"] as const;
export type Locale = (typeof LOCALES)[number];
export const DEFAULT_LOCALE: Locale = "en";
export const LOCALE_COOKIE = "crm_locale";

/**
 * Cookie-based locale, no URL routing. The catalogue comes back in this instance's words (`lead_noun`,
 * `opportunity_noun`, `partner_noun`). next-intl caches this config per request, so it is one
 * `app_settings` read per render. A failed read is the default word, not an error page.
 */
export default getRequestConfig(async () => {
  const store = await cookies();
  const raw = store.get(LOCALE_COOKIE)?.value;
  const locale: Locale = LOCALES.includes(raw as Locale) ? (raw as Locale) : DEFAULT_LOCALE;
  const nouns = await getSettings(db).then(
    (settings): RecordNouns => settings,
    (): RecordNouns => ({ leadNoun: DEFAULT_LEAD_NOUN }),
  );
  return {
    locale,
    messages: renameMessages((await import(`../../messages/${locale}.json`)).default, nouns),
  };
});
