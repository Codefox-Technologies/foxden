import "server-only";
import { getDb } from "@/lib/db";
import type { InvitedAttendee } from "@/lib/types";

/**
 * What kind of call this is, which decides whether automatic cards run at all
 * (agent-assist-jev). The pack is a sales pack: on an internal standup or a
 * delivery session with an existing client its cards are noise, so v1 keeps
 * those calls quiet and leaves the "I need help" button as the way in.
 *
 * Three sources, in rising authority: a prior from the meeting record before
 * anyone speaks, Jev's reading of the first minutes of transcript, and the
 * rep's own choice — which nothing overrides.
 */

export const CALL_TYPES = ["sales_discovery", "client_delivery", "internal_standup", "other"] as const;
export type CallType = (typeof CALL_TYPES)[number];
export type CallTypeSource = "prior" | "jev" | "user";

/** Jev may replace the prior only while it is this sure… */
export const JEV_CALL_TYPE_CONFIDENCE_MIN = 0.8;
/** …and only this early (recording-relative seconds): a call type settles fast. */
export const JEV_CALL_TYPE_WINDOW_SECONDS = 120;

export function isCallType(value: unknown): value is CallType {
  return typeof value === "string" && (CALL_TYPES as readonly string[]).includes(value);
}

/** v1: only a sales call gets automatic cards. Help requests ignore this. */
export function callTypeAllowsCards(callType: CallType): boolean {
  return callType === "sales_discovery";
}

/**
 * Titles that name a sales motion outright. "Catch-up" is here on purpose:
 * that is how Codefox books follow-ups with prospects.
 */
const SALES_TITLE = [
  /\bx\s+codefox\b/i,
  /\bcodefox\s+x\b/i,
  /\binitial\s+call\b/i,
  /\bscoping\b/i,
  /\bcatch[\s-]?up\b/i,
  /\bdemo\b/i,
  /\bpoc\b/i,
  /\bproof\s+of\s+concept\b/i,
];

/** Google room/resource calendars are invitees, not guests. */
const RESOURCE_DOMAIN = /(^|\.)resource\.calendar\.google\.com$/i;

export interface CallTypePriorInput {
  title: string;
  invitedAttendees: readonly InvitedAttendee[] | null | undefined;
  /** Lower-cased emails of the org's active members. */
  orgEmails: ReadonlySet<string>;
  /** Lower-cased external domains the org has met on an earlier finished call. */
  knownExternalDomains: ReadonlySet<string>;
}

function domainOf(email: string): string {
  const at = email.lastIndexOf("@");
  return at < 0 ? "" : email.slice(at + 1).toLowerCase();
}

/** External guests' domains; room calendars and our own people excluded. */
export function externalDomains(
  invitees: readonly InvitedAttendee[],
  orgEmails: ReadonlySet<string>,
): Set<string> {
  const domains = new Set<string>();
  for (const invitee of invitees) {
    const email = invitee.email?.toLowerCase() ?? "";
    const domain = domainOf(email);
    if (!domain || RESOURCE_DOMAIN.test(domain)) continue;
    if (invitee.isOrgMember || orgEmails.has(email)) continue;
    domains.add(domain);
  }
  return domains;
}

/**
 * Pure. Decided from the invitee list. With no invitee list at all (a pasted
 * link) it is sales, which is what v1 did for every call.
 */
export function priorCallType(input: CallTypePriorInput): CallType {
  const invitees = input.invitedAttendees ?? [];
  if (invitees.length === 0) return "sales_discovery";
  const external = externalDomains(invitees, input.orgEmails);
  if (external.size === 0) return "internal_standup";
  if (SALES_TITLE.some((pattern) => pattern.test(input.title ?? ""))) return "sales_discovery";
  for (const domain of external) {
    if (!input.knownExternalDomains.has(domain)) return "sales_discovery";
  }
  return "client_delivery";
}

export interface CallTypeResolution {
  callType: CallType;
  source: CallTypeSource;
  /** True when Jev's answer should be persisted (it moved the call type). */
  changed: boolean;
}

/**
 * Pure. The rep's choice always stands. Otherwise the stored Jev answer (or
 * the prior) holds, and a fresh Jev answer replaces it only when it is sure
 * and the call is still in its first minutes.
 */
export function resolveCallType(input: {
  stored: { callType: CallType; source: CallTypeSource } | null;
  prior: CallType;
  jev: { choice: string; confidence: number } | null;
  transcriptSeconds: number;
}): CallTypeResolution {
  const current = input.stored ?? { callType: input.prior, source: "prior" as const };
  if (current.source === "user") return { ...current, changed: false };
  const jev = input.jev;
  if (
    jev &&
    isCallType(jev.choice) &&
    jev.confidence >= JEV_CALL_TYPE_CONFIDENCE_MIN &&
    input.transcriptSeconds <= JEV_CALL_TYPE_WINDOW_SECONDS &&
    jev.choice !== current.callType
  ) {
    return { callType: jev.choice, source: "jev", changed: true };
  }
  return { ...current, changed: false };
}

function parseInvitees(value: unknown): InvitedAttendee[] | null {
  return Array.isArray(value) ? (value as InvitedAttendee[]) : null;
}

/**
 * How long a computed prior is reused. The pump asks on every pass (~5s) and
 * every panel read asks while nothing is stored, and the history scan below
 * is a query over the org's finished calls — so it is computed at
 * most once per meeting per TTL. Short enough that an invitee added mid-call
 * still moves the prior; it is never persisted, so a later Jev reading still
 * overrides it (a stored 'prior' source would change that rule).
 *
 * Process-local, like the pump's own state: Arctic runs as one process.
 */
export const CALL_TYPE_PRIOR_TTL_MS = 10 * 60_000;
/** Past this many memo entries, expired ones are swept on the next write. */
const PRIOR_MEMO_SWEEP_AT = 256;

const priorMemo = new Map<string, { callType: CallType | null; at: number }>();

function rememberPrior(key: string, callType: CallType | null, now: number): void {
  if (priorMemo.size >= PRIOR_MEMO_SWEEP_AT) {
    for (const [k, v] of priorMemo) if (now - v.at >= CALL_TYPE_PRIOR_TTL_MS) priorMemo.delete(k);
  }
  priorMemo.set(key, { callType, at: now });
}

/**
 * Reads the meeting record (json paths only, never the transcript), the org
 * roster, and — for each external domain on the invite — whether an earlier
 * finished call in this org had someone from it. Tenancy-scoped. Null for a
 * foreign or missing meeting, or no database. Memoized per (org, meeting) for
 * CALL_TYPE_PRIOR_TTL_MS.
 */
export async function loadCallTypePrior(meetingId: string, orgId: string): Promise<CallType | null> {
  const db = getDb();
  if (!db) return null;
  const key = `${orgId}\u0000${meetingId}`;
  const now = Date.now();
  const memo = priorMemo.get(key);
  if (memo && now - memo.at < CALL_TYPE_PRIOR_TTL_MS) return memo.callType;
  const callType = await computeCallTypePrior(db, meetingId, orgId);
  rememberPrior(key, callType, now);
  return callType;
}

async function computeCallTypePrior(
  db: NonNullable<ReturnType<typeof getDb>>,
  meetingId: string,
  orgId: string,
): Promise<CallType | null> {
  const [meeting] = await db<
    { title: string | null; invited: unknown; started_at: string }[]
  >`
    select data->>'title' as title,
           data->'invitedAttendees' as invited,
           started_at
      from meetings where id = ${meetingId} and org_id = ${orgId}
     limit 1`;
  if (!meeting) return null;
  const orgEmails = new Set(
    (
      await db<{ email: string }[]>`select email from users where org_id = ${orgId} and deactivated_at is null`
    ).map((row) => row.email.toLowerCase()),
  );
  const invitedAttendees = parseInvitees(meeting.invited);
  const knownExternalDomains = new Set<string>();
  // Exact domain equality, not LIKE: an invitee domain may carry `_` or `%`.
  for (const domain of externalDomains(invitedAttendees ?? [], orgEmails)) {
    const met = await db`
      select 1
        from meetings m, jsonb_array_elements(arctic_arr(m.data->'invitedAttendees')) a
       where m.org_id = ${orgId} and m.id <> ${meetingId} and m.status = 'done' and m.started_at < ${meeting.started_at}
         and strpos(a->>'email', '@') > 0
         and lower(substr(a->>'email', strpos(a->>'email', '@') + 1)) = ${domain}
       limit 1`;
    if (met.length) knownExternalDomains.add(domain);
  }
  return priorCallType({
    title: meeting.title ?? "",
    invitedAttendees,
    orgEmails,
    knownExternalDomains,
  });
}
