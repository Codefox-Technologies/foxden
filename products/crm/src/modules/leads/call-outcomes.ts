import { ladderOf, type LeadStage } from "./stage-roles";
import type { CallOutcomeRole } from "@/modules/settings/option-roles";

/**
 * Call outcomes (Bastian's spec, 2026-07-29). Pure data — no db/framework imports —
 * so it is safe to use in client components, server actions and reports alike.
 *
 * The outcomes are an ordered option list (`option_list_items`, list
 * `call_outcome`, migration 0136) that an admin renames, orders, archives and,
 * since migration 0175 took `calls.outcome` off its enum (Decision 5),
 * adds to. What an outcome does is its role (`CALL_OUTCOME_ROLES`), which
 * every rule here asks, never its key: an outcome an admin adds with no role
 * does nothing automatic. The ten below are the keys every instance ships
 * with, which the provider mappings (CloudTalk's dispositions, a transcript,
 * Cape's categories) name.
 *
 * Every call must have an outcome, and the options offered depend on the lead's
 * sales stage: each outcome says where it is offered (`offeredAt`, migration
 * 0195): before the meeting (the connection result), at discovery (the
 * qualification decision), or always.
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

/** The roles that are a conversation: what moves a lead to Contacted and what a connect rate counts. */
const CONVERSATION: ReadonlySet<string> = new Set<CallOutcomeRole>(["connected", "meeting"]);

/** The roles where somebody picked up (`calls.connected`): a conversation, or a "do not call me". */
const PICKED_UP: ReadonlySet<string> = new Set<CallOutcomeRole>(["connected", "meeting", "do_not_contact"]);

/** Whether a call with this outcome was an outreach attempt: every outcome but a wrong number. */
export const isAttemptOutcome = (outcome: string | null, roles: OutcomeRoles) => !outcome || roles.get(outcome) !== "wrong_number";

/** Where an outcome is offered (migration 0195); null on an outcome is always. */
export const OUTCOME_PHASES = ["before_meeting", "discovery"] as const;
export type OutcomePhase = (typeof OUTCOME_PHASES)[number];

/**
 * Which outcomes a lead at `stage` is offered, read off the instance's lead
 * stages (PROC-07, N4): a stage on the working ladder before the meeting-held
 * one, and a parked lead (called to see whether now is the time), are before
 * the meeting, which a stage an admin adds there is too; the meeting-held
 * stage and any after it are at discovery. A converted or disqualified lead,
 * or a stage nobody knows, is offered every outcome.
 */
export function outcomePhase(stage: string, stages: readonly LeadStage[]): OutcomePhase | null {
  if (stages.find((s) => s.key === stage)?.role === "parked") return "before_meeting";
  const ladder = ladderOf(stages);
  const at = ladder.indexOf(stage);
  if (at < 0) return null;
  const held = ladder.findIndex((key) => stages.find((s) => s.key === key)?.role === "meeting_held");
  return held >= 0 && at >= held ? "discovery" : "before_meeting";
}

/** Whether an outcome offered at `offeredAt` (null: always) is offered at `phase` (null: everything is). */
export const callOutcomeFits = (offeredAt: string | null | undefined, phase: OutcomePhase | null) =>
  !offeredAt || !phase || offeredAt === phase;

/** An active call outcome, in the list's order, with what reads a dialer's and a transcript's words (`callOutcomeWords`). */
export interface OutcomeWords {
  key: string;
  role: CallOutcomeRole | null;
  dialerWords: readonly string[];
  voicemailWords: readonly string[];
}

/**
 * Best-effort map from a dialer's free-text `disposition` (agent-set, e.g.
 * "Voicemail", "Meeting Booked", "Sale") to one of the instance's outcomes:
 * the outcome named exactly, else the one whose dialer words (migration 0195,
 * "Dialer words" in Edit list…) the disposition holds, the longest word
 * winning, so "Not answered" is No answer and not Call connected's
 * "answered"; a tie goes to the outcome first in the list. Returns null when
 * nothing matches, so the caller falls back to the answer-derived default.
 * The rep can always correct it in the CRM afterwards.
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
 * A connected call, as Bastian's PRD of 5 October defines it: the one
 * definition the outreach moves, the Contacted backfill and the funnel's
 * "Conversations" all read. It is an outcome whose role is `connected` or
 * `meeting` (migration 0175 gave the six shipped conversations those).
 * Narrower than {@link isConnectedOutcome}, which also counts
 * `do_not_contact`: a call that only established "do not call again" is not a
 * conversation that moves a lead to Contacted.
 */
export const isConversationOutcome = (outcome: string, roles: OutcomeRoles) => CONVERSATION.has(roles.get(outcome) ?? "");

/**
 * The default talk time a call with no outcome must reach to count as connected.
 * The instance's own is the `connected_call_seconds` setting (Anselm:
 * the 30-second rule is configuration); this is its fallback, and the SQL's.
 * It stays 30 for a fresh install and for every instance already running on it
 * (an instance's own value is data: migration 0193 wrote Bastian's 50).
 */
export const CONNECTED_TALK_TIME_SEC = 30;

/** How long after a call its connected status stops waiting for a transcript. */
export const CONNECTION_FINAL_AFTER_MS = 60 * 60 * 1000;

/**
 * Whether a call was a conversation: its outcome is a conversation ({@link isConversationOutcome}),
 * or it has no outcome, or only a pickup ({@link isTalkTimeGuess}), and `talkSec`
 * (`connected_call_seconds`) or more of talk time.
 *
 * `outcomeByHand` (`calls.outcome_by_hand`) says a person chose the outcome: a
 * call logged in Fennec, or an outcome somebody changed. That is their word,
 * both ways (Bastian): No answer on a long call is not a conversation,
 * Call connected on a short one is.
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
 * A call whose outcome only says somebody picked up: `call_connected` that no
 * person chose. Ingest writes it for any CloudTalk or Cape call with talk time
 * when nothing else decides, and for a disposition or a transcript that only
 * says the line was answered ("answered", "connected", a greeting the voicemail
 * words miss). Ringing, a voicemail box and Apple's call screening all pick up
 * and run 40 to 45 seconds without reaching the person (Bastian), so a
 * pickup is judged by its talk time, never taken as a conversation. Until then
 * a disposition or an inline transcript that mapped to `call_connected` counted
 * as a conversation however short the call.
 */
function isTalkTimeGuess(call: { outcome: string | null; outcomeByHand: boolean }) {
  return call.outcome === "call_connected" && !call.outcomeByHand;
}

/**
 * {@link isConnectedCall} in SQL, over a `calls` row read as `alias` (passed
 * through as written, so only ever a constant). Every report that counts
 * connected calls, the talk on them or a connect rate reads this, so the
 * Overview, Reports and the MCP reports count the conversations that move a
 * lead to Contacted and nothing else. `calls.connected` is not that: it says
 * somebody picked up (any talk time at all), which is what the missed-call
 * rescue and the transcription queue need, and it counted a 5-second pickup
 * as an answered call (Dorian: 199 flagged connected, 111 conversations).
 * `tests/integration/connected-call-sql.test.ts` keeps the two in step.
 *
 * The talk time is read from `app_settings` in the query itself, so every
 * report, catalogue column and drill that inlines this follows the instance's
 * `connected_call_seconds` without being handed it. Uncorrelated, so Postgres
 * reads it once per query; a row that is not a whole number reads as the default.
 * The outcomes and their roles are read from the outcome list the same way
 * (Decision 5), so an outcome an admin adds or gives a role counts at
 * once, in every report.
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
 * Whether {@link isConnectedCall} can be trusted yet. At ingest a call with talk
 * time is guessed connected, and the transcript can later turn it into a
 * voicemail (`reclassifyConnectedVoicemail`). So the answer is final once the
 * transcript has arrived, or once the call ended more than an hour ago and none
 * came.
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
 * Whether an outcome implies somebody picked up (`calls.connected`, which the
 * missed-call rescue reads): a conversation or a "do not call me". An outcome
 * with no role says nothing, so it is not.
 */
export function isConnectedOutcome(outcome: string, roles: OutcomeRoles): boolean {
  return PICKED_UP.has(roles.get(outcome) ?? "");
}

/**
 * The outcome a transcript reads as a voicemail greeting for: the first no
 * contact outcome (role `no_contact`) whose voicemail words it holds
 * (migration 0195, "Voicemail words" in Edit list…: the shipped No answer's
 * are phrases only a greeting says, never a live sales conversation), else
 * null. A single match is enough.
 *
 * ponytail: a keyword list, not NLP. Ceiling: a real call that happens to say
 * "leave a message" reads as voicemail — rare, and the rep corrects the outcome
 * in the CRM. Grow the words as real transcripts show new greeting wordings.
 * Not Apple's call screening ("if you record your name and reason for
 * calling, I'll see if this person is available"): the person often picks up
 * after it, so it opens conversations of several minutes as well as
 * 40-second messages. Talk time decides those.
 */
export function voicemailOutcome(transcript: string, outcomes: readonly OutcomeWords[]): string | null {
  const s = transcript.toLowerCase();
  return outcomes.find((o) => o.role === "no_contact" && o.voicemailWords.some((w) => w && s.includes(w.toLowerCase())))?.key ?? null;
}

/**
 * Derive a call outcome from its transcript alone, for when CloudTalk carries no
 * mappable rep disposition. Three cases, in the team's words: a transcript that
 * reads as a voicemail greeting is that outcome (`voicemailOutcome`), an empty
 * one ("not responded") is `no_answer`; any real content ("responded") is
 * `call_connected`. The rep can always correct it afterwards — this is the
 * auto-default, not a verdict.
 */
export function classifyCallFromTranscript(transcript: string, outcomes: readonly OutcomeWords[]): string {
  const text = transcript.trim();
  if (!text) return "no_answer";
  return voicemailOutcome(text, outcomes) ?? "call_connected";
}

/**
 * Correct a call's outcome once its transcript lands. We transcribe CloudTalk
 * audio asynchronously, so at ingest a call with any talk time is GUESSED
 * `call_connected` — but a lot of those turn out to be voicemail greetings, which
 * should read as `no_answer`. Re-derive from the transcript and only override the
 * weak ingest-time guess: never a rep's real disposition (meeting_booked, etc.),
 * and never a call already classified some other way. Returns the corrected
 * outcome, or null when no correction applies.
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
