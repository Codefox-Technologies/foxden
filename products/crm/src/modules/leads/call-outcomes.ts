import { ladderOf, type LeadStage } from "./stage-roles";
import type { CallOutcomeRole } from "@/modules/settings/option-roles";

/**
 * Client-safe. The keys every instance ships with, which the provider mappings name; the list itself is
 * rows an admin edits. Every rule here asks an outcome's role (`CALL_OUTCOME_ROLES`), never its key: one
 * an admin adds with no role does nothing automatic. Each outcome says where it is offered (`offeredAt`).
 */
export const CALL_OUTCOMES = [
  // New / Contacted
  "call_connected",
  "busy",
  "no_answer",
  "meeting_booked",
  "do_not_contact",
  "wrong_number",
  // Discovery
  "qualified_opportunity",
  "disqualified",
  "nurture",
  "no_next_step_ghosted",
] as const;

export type CallOutcome = (typeof CALL_OUTCOMES)[number];

/** Each outcome key on the instance's list, with its role (null for none): `callOutcomeRoles` reads it. */
type OutcomeRoles = ReadonlyMap<string, CallOutcomeRole | null>;

/** What moves a lead to Contacted and what a connect rate counts. */
const CONVERSATION: ReadonlySet<string> = new Set<CallOutcomeRole>(["connected", "meeting"]);

/** For `calls.connected`: a conversation, or a "do not call me". */
const PICKED_UP: ReadonlySet<string> = new Set<CallOutcomeRole>(["connected", "meeting", "do_not_contact"]);

/** Every outcome but a wrong number. */
export const isAttemptOutcome = (outcome: string | null, roles: OutcomeRoles) => !outcome || roles.get(outcome) !== "wrong_number";

/** null on an outcome is always. */
export const OUTCOME_PHASES = ["before_meeting", "discovery"] as const;
export type OutcomePhase = (typeof OUTCOME_PHASES)[number];

/**
 * A working stage before the meeting-held one, and a parked lead, are before the meeting; the meeting-held
 * stage and any after it are at discovery. A converted or disqualified lead, or an unknown stage, is
 * offered every outcome.
 */
export function outcomePhase(stage: string, stages: readonly LeadStage[]): OutcomePhase | null {
  if (stages.find((s) => s.key === stage)?.role === "parked") return "before_meeting";
  const ladder = ladderOf(stages);
  const at = ladder.indexOf(stage);
  if (at < 0) return null;
  const held = ladder.findIndex((key) => stages.find((s) => s.key === key)?.role === "meeting_held");
  return held >= 0 && at >= held ? "discovery" : "before_meeting";
}

/** null `offeredAt` is always; null `phase` is offered everything. */
export const callOutcomeFits = (offeredAt: string | null | undefined, phase: OutcomePhase | null) =>
  !offeredAt || !phase || offeredAt === phase;

export interface OutcomeWords {
  key: string;
  role: CallOutcomeRole | null;
  dialerWords: readonly string[];
  voicemailWords: readonly string[];
}

/**
 * The outcome named exactly, else the one whose dialer words the disposition holds, the longest word
 * winning, so "Not answered" is No answer and not "answered"; a tie goes to the first in the list. Null
 * when nothing matches.
 */
export function mapDisposition(raw: string, outcomes: readonly OutcomeWords[]): string | null {
  const s = raw.trim().toLowerCase();
  if (!s) return null;
  if (outcomes.some((o) => o.key === s)) return s;
  let best: { key: string; length: number } | null = null;
  for (const o of outcomes) {
    for (const word of o.dialerWords) {
      const w = word.toLowerCase();
      if (w && s.includes(w) && w.length > (best?.length ?? 0)) best = { key: o.key, length: w.length };
    }
  }
  return best?.key ?? null;
}

/**
 * The one definition of a conversation, by role (`connected` or `meeting`). Narrower than {@link
 * isConnectedOutcome}, which also counts `do_not_contact`.
 */
const isConversationOutcome = (outcome: string, roles: OutcomeRoles) => CONVERSATION.has(roles.get(outcome) ?? "");

/** The fallback of the `connected_call_seconds` setting, here and in the SQL. */
export const CONNECTED_TALK_TIME_SEC = 30;

/** How long a call's connected status waits for a transcript. */
export const CONNECTION_FINAL_AFTER_MS = 60 * 60 * 1000;

/**
 * Its outcome is a conversation, or it has no outcome or only a pickup ({@link isTalkTimeGuess}) and at
 * least `talkSec` of talk time. `outcomeByHand` means a person chose the outcome, and their word holds
 * both ways, whatever the talk time.
 */
export function isConnectedCall(call: {
  outcome: string | null;
  talkTimeSec: number;
  outcomeByHand: boolean;
}, talkSec: number, roles: OutcomeRoles): boolean {
  if (call.outcome && !isTalkTimeGuess(call)) return isConversationOutcome(call.outcome, roles);
  return call.talkTimeSec >= talkSec;
}

/**
 * `call_connected` that no person chose only says the line was answered: ringing, a voicemail box and
 * Apple's call screening all pick up and run 40 to 45 seconds. So it is judged by its talk time.
 */
function isTalkTimeGuess(call: { outcome: string | null; outcomeByHand: boolean }) {
  return call.outcome === "call_connected" && !call.outcomeByHand;
}

/**
 * {@link isConnectedCall} in SQL, over a `calls` row read as `alias` (written into the SQL, so only ever a
 * constant). Every report of connected calls must read this, never `calls.connected`, which only says
 * somebody picked up. An integration test keeps the two in step. The threshold and the outcomes' roles are
 * read from the tables in the query itself, once per query.
 */
const CONNECTED_TALK_SQL = `COALESCE((SELECT CASE WHEN value ~ '^[0-9]{1,3}$' THEN value::int END FROM app_settings WHERE key = 'connected_call_seconds'), ${CONNECTED_TALK_TIME_SEC})`;

export function connectedCallSql(alias: string): string {
  const list = (xs: readonly string[]) => xs.map((x) => `'${x.replaceAll("'", "''")}'`).join(", ");
  const outcomes = (where: string) => `(SELECT key FROM option_list_items WHERE list = 'call_outcome'${where})`;
  const guess = `(${alias}.outcome = 'call_connected' AND NOT ${alias}.outcome_by_hand)`;
  return `(CASE WHEN ${alias}.outcome IS NOT NULL AND NOT ${guess} THEN ${alias}.outcome IN ${outcomes(` AND role IN (${list([...CONVERSATION])})`)}
    ELSE ${alias}.talk_time_sec >= ${CONNECTED_TALK_SQL} END)`;
}

/**
 * At ingest a call with talk time is guessed connected, and the transcript can later turn it into a
 * voicemail. So the answer is final once the transcript has arrived, or once the call ended more than an
 * hour ago.
 */
export function isConnectionFinal(
  call: { transcript: string | null; startedAt: Date; endedAt: Date | null },
  now: Date,
): boolean {
  if (call.transcript !== null) return true;
  const ended = call.endedAt ?? call.startedAt;
  return now.getTime() - ended.getTime() > CONNECTION_FINAL_AFTER_MS;
}

/**
 * Somebody picked up (`calls.connected`): a conversation or a "do not call me". An outcome with no role
 * says nothing, so it is not.
 */
export function isConnectedOutcome(outcome: string, roles: OutcomeRoles): boolean {
  return PICKED_UP.has(roles.get(outcome) ?? "");
}

/**
 * The first `no_contact` outcome whose voicemail words it holds, else null. One match is enough, so a real
 * call that says "leave a message" reads as voicemail; the rep can correct it. Apple's call screening is
 * not a voicemail, because the person often picks up after it: talk time decides those.
 */
export function voicemailOutcome(transcript: string, outcomes: readonly OutcomeWords[]): string | null {
  const s = transcript.toLowerCase();
  return outcomes.find((o) => o.role === "no_contact" && o.voicemailWords.some((w) => w && s.includes(w.toLowerCase())))?.key ?? null;
}

/**
 * For a call with no mappable disposition: a voicemail greeting is that outcome, an empty transcript
 * `no_answer`, any real content `call_connected`.
 */
export function classifyCallFromTranscript(transcript: string, outcomes: readonly OutcomeWords[]): string {
  const text = transcript.trim();
  if (!text) return "no_answer";
  return voicemailOutcome(text, outcomes) ?? "call_connected";
}

/**
 * Overrides only the weak `call_connected` guess made at ingest, never a rep's own disposition or a call
 * classified some other way. Null when no correction applies.
 */
export function reclassifyConnectedVoicemail(
  currentOutcome: string | null,
  transcript: string,
  outcomes: readonly OutcomeWords[],
): string | null {
  if (currentOutcome !== "call_connected") return null;
  const outcome = classifyCallFromTranscript(transcript, outcomes);
  return outcome === "call_connected" ? null : outcome;
}
