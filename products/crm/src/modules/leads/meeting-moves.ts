import { and, eq, isNull } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { normalizeEmail } from "@/common/normalize";
import { users } from "@/db/schema";
import { getSettings } from "@/modules/settings/registry";
import { autoAdvanceLead, type AutoAdvanceOutcome, type AutoRung } from "./auto-advance";
import { recordRecording } from "@/modules/meetings/service";
import { recordingLead } from "@/modules/milestones/service";
import {
  calendarStatusGate,
  isDiscoveryMeeting,
  movedSentence,
  refuseMove,
  type CalendarStatusGate,
  type MoveRefusal,
} from "./calendar-status";
import { openWorkingLead } from "./service";
import { stageLabel } from "./stage-labels";

/**
 * The one writer for "a meeting happened, so a lead moved".
 *
 * Both loops — the ten-minute calendar sync and the Arctic webhook — reach it
 * with the same shape, so the gate, the cap, the lead-choosing rule and the
 * sentence on the timeline exist once. The evidence differs (a matched invite
 * vs. a recording) and so does the rung it licenses; nothing else does.
 */

export interface MeetingMoveRun {
  gate: CalendarStatusGate;
  stageLabels: string[];
  /** The cap counts these. */
  moved: number;
  /** Once the cap stopped the run, the caller stops too. */
  capped: boolean;
}

/** Read the gate once, at the top of a run. */
export async function beginMeetingMoves(db: DbOrTx): Promise<MeetingMoveRun> {
  const settings = await getSettings(db);
  return {
    gate: calendarStatusGate(settings),
    stageLabels: settings.leadStageLabels,
    moved: 0,
    capped: false,
  };
}

interface MeetingEvidence {
  contactId: string;
  person: string;
  /** When the meeting starts. Compared against the floor. */
  at: Date;
  /** Decides whether it was a discovery at all. */
  title: string;
  to: AutoRung;
  /** The rep whose calendar it came from, or the organiser resolved to a user. Null rather than a stand-in. */
  actorUserId: string | null;
  source: string;
  /** True when a recording, not an invite, is the evidence. */
  recorded?: boolean;
  /**
   * For the milestone log: the recording that proves the discovery sat, or, for an invite, when the meeting
   * was agreed (Google's creation time). Left out, the move's own time stands.
   */
  recordingId?: string;
  bookedAt?: Date | null;
  /** The name in "…, from <name>'s calendar." */
  calendarOf?: string | null;
  payload: Record<string, unknown>;
}

type MeetingMoveResult = AutoAdvanceOutcome | MoveRefusal | "no_open_lead";

/**
 * Or say why not. Never throws for a lead or a gate it may not act on, since it runs inside a webhook and
 * a sync tick. A recording also proves the discovery sat and marks the meeting Sat (`recordRecording`),
 * whether or not the lead moves; only the title and the floor decide that. No floor proves nothing.
 */
export async function moveLeadForMeeting(
  tx: DbOrTx,
  run: MeetingMoveRun,
  evidence: MeetingEvidence,
): Promise<MeetingMoveResult> {
  const { floor, discoveryTitle } = run.gate;
  // Before the move: a lead in Nurture that the recording brings back to Discovery booked is then moved on
  // like any other.
  if (
    evidence.recordingId &&
    floor &&
    evidence.at.getTime() >= floor.getTime() &&
    isDiscoveryMeeting(evidence.title, discoveryTitle)
  ) {
    const open = await openWorkingLead(tx, evidence.contactId);
    // The sat row counts with the booking of the meeting the recording shows sat.
    const lead = await recordingLead(tx, { contactId: evidence.contactId, leadId: open?.id });
    if (lead) await recordRecording(tx, { leadId: lead.id, recordingId: evidence.recordingId, at: evidence.at });
  }
  return moveLead(tx, run, evidence);
}

async function moveLead(tx: DbOrTx, run: MeetingMoveRun, evidence: MeetingEvidence): Promise<MeetingMoveResult> {
  const refusal = refuseMove(run.gate, evidence.at, run.moved, evidence.title);
  if (refusal) {
    if (refusal === "capped" && !run.capped) {
      run.capped = true;
      // A refused booking is left unstamped and offered again next tick: the cap is a rate limit, not a loss.
      // Logged, because a run that wants to move this many leads is usually matching wrongly.
      console.log(
        `[calendar-status] stopped at the cap of ${run.gate.cap} lead(s) in one run: ` +
          `next would have been ${evidence.contactId} → ${evidence.to}. ` +
          `The rest wait for the next run rather than being dropped; if this ` +
          `line repeats, check why the matching wants so many.`,
      );
    }
    return refusal;
  }

  const lead = await openWorkingLead(tx, evidence.contactId);
  if (!lead) return "no_open_lead";

  const outcome = await autoAdvanceLead(tx, {
    leadId: lead.id,
    to: evidence.to,
    actorUserId: evidence.actorUserId,
    because: {
      title: movedSentence({
        stage: stageLabel(run.stageLabels, evidence.to),
        person: evidence.person,
        at: evidence.at,
        calendarOf: evidence.calendarOf ?? null,
        recorded: evidence.recorded,
      }),
      source: evidence.source,
      payload: evidence.payload,
    },
    evidence: evidence.recordingId
      ? { at: evidence.at, meetingRef: evidence.recordingId }
      : { at: evidence.bookedAt ?? null },
  });
  if (outcome === "advanced") run.moved += 1;
  return outcome;
}

/** Null when it is nobody here: naming nobody is better than naming the wrong person. */
export async function activeUserByEmail(
  db: DbOrTx,
  email: string | null | undefined,
): Promise<{ id: string; name: string | null } | null> {
  const normalized = normalizeEmail(email ?? "");
  if (!normalized) return null;
  const [row] = await db
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(and(eq(users.email, normalized), isNull(users.disabledAt)))
    .limit(1);
  return row ?? null;
}
