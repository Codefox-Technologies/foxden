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
 * Cookie-based locale (no URL routing — right fit for an internal tool:
 * each user keeps their own language, links stay identical).
 *
 * The catalogue comes back in this instance's words for a lead, an opportunity
 * and a partner (`lead_noun`, `opportunity_noun`, `partner_noun`),
 * which is how one setting reaches every server and client component — the
 * partner portal's included, so this is one more instance-configuration read
 * the portal makes, beside `lib/portal-brand.ts`. next-intl caches this config
 * per request, so it is one small `app_settings` read per render. A settings
 * row must never take a page down (registry.ts), so a failed read is the
 * default word, not an error page.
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
