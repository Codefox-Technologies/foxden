import { normalizeRecordings, type Meeting } from "./types";
import {
  contentIndexTerms,
  contentIndexTermSets,
  openContent,
  sealContent,
  SealedContentError,
  sealTargetKeyId,
} from "./sealed-content";
import { PLAIN_KEY_ID } from "./transcript-crypto";

/**
 * A private meeting's words, and the names of who said them, are sealed into `meetings.sealed`; what SQL reads
 * (status, times, shares, invitees) stays clear in `data`. Any other visibility keeps everything in `data` and
 * the sealed columns NULL.
 * Reading merges, and `data` wins: a content key there was written later, by a SQL patch, an import or an
 * older build, and the sweep seals the merged result. {@link PRESENCE_KEY} stays clear because SQL asks
 * whether a meeting was written up; it says a field is not empty, never what it holds. Pure: no database.
 */

export const SEALED_FIELDS = [
  "title", // what the meeting is about
  "rawNotes", // the owner's own notes
  "enhancedNotes", // AI notes built from the transcript
  "summary", // tl;dr, decisions, action items, topics
  "participants", // names of who was there
  "speakerNames", // names given to transcript speakers
  "detectedParticipants", // names (and matched emails) the bot saw in the roster
] as const satisfies readonly (keyof Meeting)[];

/**
 * `Meeting.import` sub-keys that name the recording. `sourceKey` is not sealed, though it can hold the file
 * name: a unique index and the duplicate check read it.
 */
export const SEALED_IMPORT_FIELDS = ["name", "sourceUrl", "autoTitleFrom", "error"] as const;

/** The clear marker a sealed row keeps in `data`. */
export const PRESENCE_KEY = "sealedHas";

export type SealedContent = Partial<Record<(typeof SEALED_FIELDS)[number], unknown>> & {
  import?: Partial<Record<(typeof SEALED_IMPORT_FIELDS)[number], unknown>>;
};

type Doc = Record<string, unknown>;

const has = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

/** `undefined` is not content, because JSON drops it; `null` is: "not written yet" is worth keeping. */
export function splitContent(m: Meeting): { rest: Doc; content: SealedContent } {
  const rest: Doc = { ...(m as unknown as Doc) };
  const content: SealedContent = {};
  for (const k of SEALED_FIELDS) {
    if (m[k] !== undefined) (content as Doc)[k] = m[k];
    delete rest[k];
  }
  if (m.import) {
    const imp: Doc = { ...(m.import as unknown as Doc) };
    const sealedImp: Doc = {};
    for (const k of SEALED_IMPORT_FIELDS) {
      if (imp[k] !== undefined) sealedImp[k] = imp[k];
      delete imp[k];
    }
    if (Object.keys(sealedImp).length) content.import = sealedImp;
    rest.import = imp;
  }
  const presence: Record<string, true> = {};
  if (m.summary && typeof m.summary === "object") presence.summary = true;
  if (typeof m.enhancedNotes === "string" && m.enhancedNotes !== "") presence.enhancedNotes = true;
  if (Object.keys(presence).length) rest[PRESENCE_KEY] = presence;
  return { rest, content };
}

export function withoutPresence(data: Doc): Doc {
  if (!has(data, PRESENCE_KEY)) return data;
  const { [PRESENCE_KEY]: _marker, ...rest } = data;
  return rest;
}

/** A key `data` already has wins. */
export function mergeSealed(data: Doc, content: SealedContent): Doc {
  const out: Doc = { ...withoutPresence(data) };
  for (const k of SEALED_FIELDS) if (!has(out, k) && has(content, k)) out[k] = (content as Doc)[k];
  if (content.import) {
    const imp: Doc = { ...((out.import as Doc | undefined) ?? {}) };
    for (const k of SEALED_IMPORT_FIELDS) if (!has(imp, k) && has(content.import, k)) imp[k] = (content.import as Doc)[k];
    out.import = imp;
  }
  return out;
}

export interface SealedMeetingRow {
  data: Meeting;
  sealed?: string | null;
  sealed_key_id?: string | null;
}

/**
 * Every read that returns a Meeting goes through here. A row that cannot be opened throws SealedContentError,
 * never a meeting with blank content that a later write could save back.
 */
export function decodeMeetingRow(row: SealedMeetingRow, env: NodeJS.ProcessEnv = process.env): Meeting {
  const data = row.data as unknown as Doc;
  const doc = row.sealed == null ? withoutPresence(data) : mergeSealed(data, openMeetingContent(String(data.id), row.sealed, row.sealed_key_id ?? "", env));
  const m = normalizeRecordings(doc as unknown as Meeting);
  // Old rows have no `transcript` key, and list reads strip it; callers expect an array.
  if (!Array.isArray(m.transcript)) m.transcript = [];
  return m;
}

/** In place of a private meeting no key can open. */
export const LOCKED_TITLE = "Locked meeting";

/**
 * For a list that is only shown: one unreadable meeting must not hide the others. Never for a read that is
 * saved back.
 */
export function decodeListedRow(row: SealedMeetingRow): Meeting {
  try {
    return decodeMeetingRow(row);
  } catch (err) {
    if (!(err instanceof SealedContentError)) throw err;
    const blank: SealedContent = { title: LOCKED_TITLE, rawNotes: "", enhancedNotes: null, summary: null, participants: [] };
    return decodeMeetingRow({ data: mergeSealed(row.data as unknown as Doc, blank) as unknown as Meeting });
  }
}

/** Bound into the ciphertext, so a blob cannot be moved to another row. */
const aad = (meetingId: string) => [meetingId];

export function sealMeetingContent(
  meetingId: string,
  content: SealedContent,
  env: NodeJS.ProcessEnv = process.env,
): { sealed: string; keyId: string; terms: string[] } {
  const sealed = sealContent("meeting", JSON.stringify(content), aad(meetingId), env);
  return { sealed: sealed.text, keyId: sealed.keyId, terms: meetingIndexTerms(content, sealed.keyId, env) };
}

/** Throws SealedContentError for a missing key or a blob that fails authentication. */
export function openMeetingContent(
  meetingId: string,
  sealed: string,
  keyId: string,
  env: NodeJS.ProcessEnv = process.env,
): SealedContent {
  const text = openContent("meeting", sealed, keyId, aad(meetingId), env);
  return JSON.parse(text) as SealedContent;
}

/** What the full-text index sees, minus the invitees, which stay clear. */
function searchableText(c: SealedContent): string {
  const summary = c.summary as { tldr?: unknown; topics?: unknown } | null | undefined;
  const parts: unknown[] = [
    c.title,
    summary?.tldr,
    ...(Array.isArray(summary?.topics) ? (summary.topics as unknown[]) : []),
    c.rawNotes,
    c.enhancedNotes,
    ...(Array.isArray(c.participants) ? (c.participants as unknown[]) : []),
  ];
  return parts.filter((p): p is string | number => typeof p === "string" || typeof p === "number").join(" ");
}

export function meetingIndexTerms(c: SealedContent, keyId: string, env: NodeJS.ProcessEnv = process.env): string[] {
  return contentIndexTerms("meeting", searchableText(c), keyId, env);
}

/** One set per key a row may be sealed under, or null. */
export function meetingTermSets(q: string, env: NodeJS.ProcessEnv = process.env): string[][] | null {
  return contentIndexTermSets("meeting", q, env);
}

/** What a fully swept private meeting carries. */
export function meetingTargetKeyId(env: NodeJS.ProcessEnv = process.env): string {
  return sealTargetKeyId("meeting", env);
}

export { PLAIN_KEY_ID };
