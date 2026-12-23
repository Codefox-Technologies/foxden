/**
 * Answers which record another app's id became, as a kind and an id only. It never reads the record's
 * data, so the record page it leads to decides who may see it. The two paths must match
 * `packages/shared/src/contracts/fennec-find.ts`.
 */

type SourceRecordKind = "deal" | "lead" | "contact" | "company";

interface SourceRecord {
  kind: SourceRecordKind;
  id: string;
  path: string;
}

export interface SourceActivity {
  dealId: string | null;
  contactId: string | null;
  subjectType: "contact" | "deal" | "company";
  subjectId: string;
  payload: Record<string, unknown> | null;
}

export interface SourceRecordsRepo {
  /** The most recent activity whose payload holds `key` = `id`, and `source` where one is asked for. */
  latestActivity(match: { key: "recallMeetingId" | "pampasResponseId"; id: string; source?: string }): Promise<SourceActivity | null>;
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
 * The most specific it carries: deal, else lead, else contact, else company. A deleted lead is skipped
 * rather than sent to a 404.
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
 * Null while Fennec has not matched the meeting to anybody. The most recent activity wins: Arctic notifies
 * twice, and a meeting with several attendees is filed once per matched person.
 */
export async function findRecordFromArcticMeeting(repo: SourceRecordsRepo, meetingId: string): Promise<SourceRecord | null> {
  const activity = await repo.latestActivity({ key: "recallMeetingId", id: meetingId, source: "recall" });
  return activity ? recordOf(repo, activity) : null;
}

/**
 * The person when the lead was deleted; null while the worker has not filed it. A response folded into a
 * lead already being worked is the note on that lead, so it finds that lead.
 */
export async function findRecordFromPampasResponse(repo: SourceRecordsRepo, responseId: string): Promise<SourceRecord | null> {
  const activity = await repo.latestActivity({ key: "pampasResponseId", id: responseId });
  // A website lead is never on a deal, whatever the activity's own deal says.
  return activity ? recordOf(repo, { ...activity, dealId: null }) : null;
}

/** These names are the MCP tool's argument values. */
export const FIND_SOURCES = ["arctic_meeting", "pampas_response"] as const;
type FindSource = (typeof FIND_SOURCES)[number];

export function findRecordFromSource(repo: SourceRecordsRepo, source: FindSource, id: string): Promise<SourceRecord | null> {
  return source === "arctic_meeting" ? findRecordFromArcticMeeting(repo, id) : findRecordFromPampasResponse(repo, id);
}
