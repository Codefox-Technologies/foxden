/**
 * Find the Fennec record another suite app's thing became, by that app's own id.
 *
 * Arctic and Pampas link to Fennec before Fennec has filed anything: Fennec answers their webhook and its worker
 * files the lead or matches the meeting a minute later, so only Fennec knows the id. The two paths are
 * `packages/shared/src/contracts/fennec-find.ts`'s. This module only answers WHICH record, as a kind and an id;
 * it never reads the record's data, so the record page it leads to is what decides who may see it.
 *
 * Both finds read one place, the timeline: the activity the worker wrote carries the sender's id in its jsonb
 * payload (`recallMeetingId` for a meeting, `pampasResponseId` for a website lead), so no table of its own.
 */

export type SourceRecordKind = "deal" | "lead" | "contact" | "company";

/** A record to open: what it is, its id and its page. */
export interface SourceRecord {
  kind: SourceRecordKind;
  id: string;
  path: string;
}

/** The part of a timeline activity the finds read. */
export interface SourceActivity {
  dealId: string | null;
  contactId: string | null;
  subjectType: "contact" | "deal" | "company";
  subjectId: string;
  payload: Record<string, unknown> | null;
}

/** What the finds read. The database answers it in `repository.ts`; a test fakes it. */
export interface SourceRecordsRepo {
  /** The most recent activity whose payload holds `key` = `id`, and `source` where one is asked for. */
  latestActivity(match: { key: "recallMeetingId" | "pampasResponseId"; id: string; source?: string }): Promise<SourceActivity | null>;
  /** The ids, of those given, that are still a lead. */
  existingLeadIds(ids: readonly string[]): Promise<ReadonlySet<string>>;
}

/** The ways an id in the two find paths is a record, as a page path. */
const PAGE: Record<SourceRecordKind, string> = {
  deal: "/deals",
  lead: "/leads",
  contact: "/contacts",
  company: "/companies",
};

function record(kind: SourceRecordKind, id: string): SourceRecord {
  return { kind, id, path: `${PAGE[kind]}/${encodeURIComponent(id)}` };
}

/**
 * The record an activity belongs to, the most specific it carries: its deal, else the lead it names, else its
 * contact, else its company. A lead that has been deleted is skipped rather than sent to a 404.
 */
async function recordOf(repo: SourceRecordsRepo, activity: SourceActivity): Promise<SourceRecord | null> {
  if (activity.dealId) return record("deal", activity.dealId);
  const named = activity.payload?.leadId;
  if (typeof named === "string" && named && (await repo.existingLeadIds([named])).has(named)) return record("lead", named);
  if (activity.contactId) return record("contact", activity.contactId);
  if (activity.subjectType === "company") return record("company", activity.subjectId);
  if (activity.subjectType === "deal") return record("deal", activity.subjectId);
  if (activity.subjectType === "contact") return record("contact", activity.subjectId);
  return null;
}

/**
 * The record an Arctic meeting was filed on (deal, else lead, else contact, else company), or null while Fennec
 * has not matched the meeting to anybody. The most recent activity wins: Arctic notifies twice and a meeting
 * with several attendees is filed once per matched person.
 */
export async function findRecordFromArcticMeeting(repo: SourceRecordsRepo, meetingId: string): Promise<SourceRecord | null> {
  const activity = await repo.latestActivity({ key: "recallMeetingId", id: meetingId, source: "recall" });
  return activity ? recordOf(repo, activity) : null;
}

/**
 * The lead a Pampas response became, else the person it filed (the lead was deleted), or null while the worker
 * has not filed it. A response folded into a lead already being worked is the note on that lead, so it finds
 * that lead.
 */
export async function findRecordFromPampasResponse(repo: SourceRecordsRepo, responseId: string): Promise<SourceRecord | null> {
  const activity = await repo.latestActivity({ key: "pampasResponseId", id: responseId });
  // A website lead is never on a deal: the lead (or its person) is the answer, whatever the activity's own deal.
  return activity ? recordOf(repo, { ...activity, dealId: null }) : null;
}

/** The sources a find can start from, named as the MCP tool takes them. */
export const FIND_SOURCES = ["arctic_meeting", "pampas_response"] as const;
export type FindSource = (typeof FIND_SOURCES)[number];

export function findRecordFromSource(repo: SourceRecordsRepo, source: FindSource, id: string): Promise<SourceRecord | null> {
  return source === "arctic_meeting" ? findRecordFromArcticMeeting(repo, id) : findRecordFromPampasResponse(repo, id);
}
