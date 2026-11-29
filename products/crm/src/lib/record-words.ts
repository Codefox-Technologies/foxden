import { cache } from "react";
import { db } from "@/db/client";
import { DEFAULT_LEAD_NOUN, renameRecords, type RecordNouns } from "@/modules/leads/noun";
import { getSettings } from "@/modules/settings/registry";

/**
 * `useRecordWords` for a server component: copy written in the code, in this
 * instance's words for a lead, an opportunity and a partner (REP-09, Corwin).
 * One settings read per request; a failed read is the default words,
 * as `i18n/request.ts` does, since a settings row must never take a page down.
 */
export const recordWords = cache(async (): Promise<(text: string) => string> => {
  const nouns = await getSettings(db).then(
    (settings): RecordNouns => settings,
    (): RecordNouns => ({ leadNoun: DEFAULT_LEAD_NOUN }),
  );
  return (text: string) => renameRecords(text, nouns);
});
