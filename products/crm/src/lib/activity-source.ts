/**
 * Where a timeline activity came from, when that is not the same as its kind.
 *
 * A synced Gmail message is written with `kind: "note"` — the timeline's kinds
 * are about shape, and an email body is a note-shaped thing. That was fine until
 * it wasn't: Bastian reported drafts on timelines, and when he looked he could
 * not tell a message the sync had written from one a rep had typed, or a
 * 25-August one from something that arrived this morning. Both render as an
 * untitled grey dot with whatever text is in the body.
 *
 * The source is already recorded — `persistEmail` writes `payload.source`
 * (`gmail-sync`), and the manual importer writes `gmail-import`. Nothing read
 * it. This reads it.
 */

/** The sources worth naming on a timeline row. */
const LABELLED: Record<string, SourceKey> = {
  "gmail-sync": "gmailSync",
  "gmail-import": "gmailImport",
  // Outlook's twins (Microsoft 365), labelled the same way.
  "outlook-sync": "outlookSync",
  "outlook-import": "outlookImport",
  // A stage a rep did not set. The sentence already says which meeting; the
  // badge is what makes an automatic row scannable in a list of a rep's own.
  calendar: "calendar",
  arctic: "arctic",
  // Something a signer did in Corsac — opened the document, or signed it. The
  // row reads as a sentence either way; the badge says which product saw it.
  corsac: "corsac",
  // A call Cape carried. The source is the call's provider, so a CloudTalk one stays unlabelled.
  cape: "cape",
  // A visit to a Library room linked to the deal: the old data room's note, written by Library.
  library: "library",
  // A lead opened from a Culpeo conversation ("Add as a lead"): the trace links back to the chat.
  culpeo: "culpeo",
};

type SourceKey = "gmailSync" | "gmailImport" | "outlookSync" | "outlookImport" | "calendar" | "arctic" | "corsac" | "cape" | "library" | "culpeo";

/**
 * The i18n key suffix for an activity's source, or null when there is nothing
 * to say. `payload` is jsonb — it is whatever was written, so it is read
 * defensively rather than cast.
 */
export function activitySourceKey(payload: unknown): SourceKey | null {
  if (typeof payload !== "object" || payload === null) return null;
  const source = (payload as { source?: unknown }).source;
  return typeof source === "string" ? (LABELLED[source] ?? null) : null;
}
