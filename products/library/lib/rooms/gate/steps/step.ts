/**
 * One kind of gate step (design §11.4): what its owner configures, whom it may open the room
 * for, and the state it is in for one invitee, read from the records loaded for the whole view (so a
 * kind's `evaluate` reads nothing itself and the owner's screen evaluates every invitee from one load).
 *
 * A built-in kind keeps its own records (acceptances, verifications, answers, approvals). A kind whose
 * truth is held outside Library (Corsac's signing, Fennec's deal document) names a `source`: its state is
 * kept in `gate_states`, fed by deduplicated events (../events.ts) and reconciled (../reconcile.ts).
 */
import type { z } from "zod/v3";
import type { DbOrTx } from "@/lib/db/client";
import type { gateAcceptances, gateAnswers, gateApprovals, gateStates, gateSteps, gateVerifications, OpensFor } from "@/lib/db/schema";
import type { RoomRow } from "@/lib/rooms/rooms";
import type { Viewer } from "@/lib/spaces/access";

export type StepRow = typeof gateSteps.$inferSelect;
export type AcceptanceRow = typeof gateAcceptances.$inferSelect;
export type VerificationRow = typeof gateVerifications.$inferSelect;
export type AnswerRow = typeof gateAnswers.$inferSelect;
export type ApprovalRow = typeof gateApprovals.$inferSelect;
export type StateRow = typeof gateStates.$inferSelect;

/** Why a step is shut that the person cannot change by taking it. */
export type LockedWhy =
  /** Its source is not set up on this Library (Corsac, Fennec), or the kind is not built yet. */
  | "not-connected"
  /** Its source did not answer, or refused. */
  | "unavailable"
  /** Its source did not answer within the budget: "could not confirm, try again". */
  | "unconfirmed"
  /** A kind this build does not know (one a later build added, after a rollback). */
  | "unknown-kind"
  /** Its configuration does not hold, or what it shows cannot be shown (the terms have gone). */
  | "not-ready";

export type StepState =
  | { state: "done"; at: Date | null }
  /** This person takes it now. */
  | { state: "todo" }
  /** Taken, and waiting on someone else: an approver, a signatory. */
  | { state: "waiting"; on: string | null }
  /** Someone who decides said no. */
  | { state: "refused" }
  | { state: "locked"; why: LockedWhy };

/** Everything recorded for the steps of one room, for the invitees asked about. */
export interface GateRecords {
  acceptances: AcceptanceRow[];
  verifications: VerificationRow[];
  answers: AnswerRow[];
  approvals: ApprovalRow[];
  /** A source's states: everyone's (invitee NULL) and these invitees'. */
  states: StateRow[];
}

export interface EvaluateInput<C, P> {
  step: StepRow;
  config: C;
  prepared: P;
  room: RoomRow;
  invitee: { id: string; email: string };
  records: GateRecords;
  now: Date;
}

/** What a source outside Library answers for one state: done or not now, its word for it, and what it follows there. */
export interface SourceFact {
  done: boolean;
  why?: string | null;
  ref?: string | null;
}

/**
 * A source a kind follows (filled by phase 2's signing and deal-room work). `read` is how reconciliation
 * asks it, and must give up when `signal` aborts (the budget); throwing is "unavailable", and "nothing made
 * there yet" is `{ done: false }`. Its events reach the engine through ../events.ts's `applyFact`.
 */
export interface SourceAdapter {
  /** The name `gate_events.source` records. */
  name: string;
  read(input: { db: DbOrTx; room: RoomRow; step: StepRow; inviteeId: string | null; state: StateRow | null; signal: AbortSignal }): Promise<SourceFact>;
}

/** The room a step is configured for, and who is configuring it. */
export interface ConfigureContext {
  db: DbOrTx;
  viewer: Viewer;
  room: RoomRow;
  /** The configuration it had, when it is being changed. */
  before: unknown;
}

export interface GateStepKind<C = unknown, P = unknown> {
  kind: string;
  /** The owner's name for the kind. */
  label: string;
  /** One line the owner reads when choosing it. */
  describe: string;
  /** The visitor's heading for a step that sets none. */
  title: string;
  /** Whom it may open the room for, and the default (founder). */
  opensFor: { default: OpensFor; choices: readonly OpensFor[] };
  /** Whether it can be taken on this install (its source set up, the kind built); while not, it is locked "not-connected" and nothing is asked. */
  connected(): boolean;
  /**
   * Why a step of it cannot be passed on this install while it otherwise can be set up, or null. Unlike `connected`,
   * nothing is locked by it (what people already did under it stands): the owner is not offered the kind, an existing
   * step says so in Share, and a visitor is told plainly instead of being handed a button that fails.
   */
  blocked?(): string | null;
  /** A source outside Library, or null for a kind that keeps its own records. */
  source: SourceAdapter | null;
  /** What the stored configuration must be; one that does not parse is "not-ready". */
  schema: z.ZodType<C>;
  /** A configuration from the owner's form, checked against the room (throws RoomRefusal). */
  configure(raw: FormValues, ctx: ConfigureContext): Promise<C>;
  /** After a step of this kind is added or changed, in the owner's transaction (`before` null when added): what a source makes for it (Corsac's document). */
  saved?(tx: DbOrTx, input: { viewer: Viewer; room: RoomRow; step: StepRow; before: Pick<StepRow, "config" | "opensFor"> | null }): Promise<void>;
  /** After a step of this kind is taken out of the gate, in the owner's transaction. */
  removed?(tx: DbOrTx, input: { viewer: Viewer; room: RoomRow; step: StepRow }): Promise<void>;
  /** What every invitee's evaluation needs of this step, read once per view. */
  prepare(db: DbOrTx, room: RoomRow, step: StepRow, config: C): Promise<P>;
  evaluate(input: EvaluateInput<C, P>): StepState;
}

/** A form's fields by name; a repeated field is its last value unless the kind reads it as a list. */
export type FormValues = Record<string, string>;

/** The visitor's heading and introduction every kind may set. */
export interface Wording {
  title?: string;
  intro?: string;
}

/** The newest of rows by a time, or undefined. */
export function newest<T>(rows: readonly T[], at: (r: T) => Date): T | undefined {
  let best: T | undefined;
  for (const r of rows) if (!best || at(r) > at(best)) best = r;
  return best;
}

/** The state a source holds for this step and person: everyone's for an `everyone` step, theirs for `each_person`. */
export const sourceState = (records: GateRecords, step: StepRow, inviteeId: string): StateRow | undefined =>
  records.states.find((s) => s.stepId === step.id && s.inviteeId === (step.opensFor === "everyone" ? null : inviteeId));
