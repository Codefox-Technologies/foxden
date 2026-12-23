/**
 * A synced email is written with `kind: "note"`, so without its source nobody can tell it from one a rep
 * typed. Reads `payload.source`.
 */

const LABELLED: Record<string, SourceKey> = {
  "gmail-sync": "gmailSync",
  "gmail-import": "gmailImport",
  "outlook-sync": "outlookSync",
  "outlook-import": "outlookImport",
  // A stage a rep did not set: the badge makes an automatic row scannable.
  calendar: "calendar",
  arctic: "arctic",
  // A meeting booked through an Arctic link, still to come.
  "arctic-booking": "arctic",
  corsac: "corsac",
  // The source is the call's provider, so a CloudTalk one stays unlabelled.
  cape: "cape",
  library: "library",
  culpeo: "culpeo",
  // A campaign Growth sent the person, or a link they clicked in it: an email_event, never a sales touch.
  growth: "growth",
};

type SourceKey =
  | "gmailSync"
  | "gmailImport"
  | "outlookSync"
  | "outlookImport"
  | "calendar"
  | "arctic"
  | "corsac"
  | "cape"
  | "library"
  | "culpeo"
  | "growth";

/** Null when there is nothing to say. `payload` is jsonb, whatever was written, so it is read defensively. */
export function activitySourceKey(payload: unknown): SourceKey | null {
  if (typeof payload !== "object" || payload === null) return null;
  const source = (payload as { source?: unknown }).source;
  return typeof source === "string" ? (LABELLED[source] ?? null) : null;
}

const SOURCE_APP: Partial<Record<SourceKey, string>> = {
  arctic: "recall",
  corsac: "corsac",
  cape: "cape",
  library: "library",
  culpeo: "communications",
  growth: "growth",
};

export function activitySourceApp(key: SourceKey): string | null {
  return SOURCE_APP[key] ?? null;
}
