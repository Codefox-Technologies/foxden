/**
 * A comment and credentials (design §16.4): every comment's body, and every thread's quote with its
 * context, is scanned with the suite's scanner (`packages/shared/src/files/credentials.ts`). Flagged, it
 * is saved and shown to people, and withheld from agent identities, export and mail ("open Vulpes to read
 * it"), as a flagged version is.
 */
import { findCredentials } from "@codefox/shared/files/credentials.ts";

/** Whether any of these texts holds a credential-shaped value. */
export function holdsCredential(...texts: Array<string | null | undefined>): boolean {
  return texts.some((t) => !!t && findCredentials(t).length > 0);
}

/** What a notice, a mail or an agent is given in place of a flagged comment's text. */
export const WITHHELD_WORDS = "This comment may hold a credential, so it is not sent here. Open Vulpes to read it.";
