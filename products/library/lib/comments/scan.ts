/**
 * Every comment's body and every thread's quote with its context is scanned. Flagged, it is saved and
 * shown to people, and withheld from agent identities, export and mail, as a flagged version is.
 */
import { findCredentials } from "@codefox/shared/files/credentials.ts";

export function holdsCredential(...texts: Array<string | null | undefined>): boolean {
  return texts.some((t) => !!t && findCredentials(t).length > 0);
}

/** What a notice, a mail or an agent is given in place of a flagged comment's text. */
export const WITHHELD_WORDS = "This comment may hold a credential, so it is not sent here. Open Vulpes to read it.";
