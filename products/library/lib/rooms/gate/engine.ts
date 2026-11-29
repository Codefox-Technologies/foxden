/**
 * The gate's engine (design §11.4): a room's live steps in order, each evaluated for an
 * invitee from the records loaded once for the view, and what that makes of the gate.
 *
 * - **The state is derived, never set by hand**: a built-in step from its own records, a step whose truth
 *   is outside Library from the state its source last confirmed (./events.ts).
 * - **It fails closed.** No steps is shut (a gated item opens only through a gate). A kind this build does
 *   not know, a configuration that does not parse, a source not set up, unreachable or too slow: locked.
 * - **Each step says whom it opens the room for.** `everyone`: one state for the room's invitees together
 *   (a document the named signatory signs). `each_person`: each invitee's own (an acceptance, an answer, a
 *   verification, an approval).
 * - **The gate is open for a person when every live step is done for them.** The order is the order they
 *   take them in; the next is the first not done.
 * - **Each item opens after a step of its own** (0044, `itemDecision`): only the live steps up to and including
 *   it count, since visitors take them in order. None named, or one no longer live, is every live step, the
 *   rule every room had before 0044, so a removed step can only keep an item shut longer.
 * - **After any gap, before a gated item, the sources are asked** (./reconcile.ts), within the budget.
 */
import { and, asc, eq, inArray, isNull, or } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { gateAcceptances, gateAnswers, gateApprovals, gateStates, gateSteps, gateVerifications, invitees } from "@/lib/db/schema";
import type { RoomRow } from "@/lib/rooms/rooms";
import { reconcileGaps, targetKey, type Outcome, type ReconcileTarget } from "./reconcile";
import { kindOf, STEPS, type AnyKind } from "./steps";
import type { GateRecords, StepRow, StepState } from "./steps/step";

export type GateDecision = { open: true } | { open: false; reason: "no-steps" | "locked" | "unavailable" | "unconfirmed" };

export interface StepView {
  step: StepRow;
  /** Its kind, or null for one this build does not know. */
  kind: AnyKind | null;
  /** Its configuration as its kind's schema reads it, or null when it does not parse. */
  config: unknown;
  /** What its kind prepared for this view. */
  prepared: unknown;
  /** The visitor's heading for it. */
  title: string;
  state: StepState;
}

export interface GateView {
  steps: StepView[];
  open: boolean;
  /** The step this person takes next: the first not done. */
  current: StepView | null;
  decision: GateDecision;
}

export interface ViewOptions {
  now?: Date;
  /** The kinds this view knows (every built-in one unless a test adds its own). */
  kinds?: readonly AnyKind[];
  /** Ask the sources about any gap first, as before a gated item (the visitor's views); off on the owner's screens. */
  reconcile?: boolean | { budgetMs?: number; everyMs?: number };
  /**
   * Someone who has just arrived, with no row of their own (a room previewed as a visitor, 0046): the gate as it
   * stands for a person who has taken no step. Never reconciled, since nothing of theirs is anywhere to ask about.
   */
  visitor?: { id: string; email: string };
}

/** The room's live steps, in order. */
export async function liveSteps(db: DbOrTx, room: Pick<RoomRow, "id" | "organisationId">): Promise<StepRow[]> {
  return db
    .select()
    .from(gateSteps)
    .where(and(eq(gateSteps.organisationId, room.organisationId), eq(gateSteps.roomId, room.id), isNull(gateSteps.removedAt)))
    .orderBy(asc(gateSteps.position), asc(gateSteps.createdAt));
}

/** Everything recorded at these steps for these invitees (and a source's states for everyone). */
export const NO_RECORDS: GateRecords = { acceptances: [], verifications: [], answers: [], approvals: [], states: [] };

export async function loadRecords(db: DbOrTx, stepIds: string[], inviteeIds: string[]): Promise<GateRecords> {
  if (!stepIds.length) return NO_RECORDS;
  const ids = inviteeIds.length ? inviteeIds : ["-"];
  const [acceptances, verifications, answers, approvals, states] = await Promise.all([
    db.select().from(gateAcceptances).where(and(inArray(gateAcceptances.stepId, stepIds), inArray(gateAcceptances.inviteeId, ids))),
    db.select().from(gateVerifications).where(and(inArray(gateVerifications.stepId, stepIds), inArray(gateVerifications.inviteeId, ids))),
    db.select().from(gateAnswers).where(and(inArray(gateAnswers.stepId, stepIds), inArray(gateAnswers.inviteeId, ids))),
    db.select().from(gateApprovals).where(and(inArray(gateApprovals.stepId, stepIds), inArray(gateApprovals.inviteeId, ids))),
    db.select().from(gateStates).where(and(inArray(gateStates.stepId, stepIds), or(isNull(gateStates.inviteeId), inArray(gateStates.inviteeId, ids)))),
  ]);
  return { acceptances, verifications, answers, approvals, states };
}

export interface Prepared {
  step: StepRow;
  kind: AnyKind | null;
  config: unknown;
  prepared: unknown;
  title: string;
  /** Locked before anyone is asked: unknown, not parsing, not connected. */
  locked: StepState | null;
}

/** Each step's kind, configuration and preparation, once per view; and what locks it before anyone is asked. */
export async function prepareSteps(db: DbOrTx, room: RoomRow, steps: StepRow[], kinds: readonly AnyKind[]): Promise<Prepared[]> {
  return Promise.all(
    steps.map(async (step): Promise<Prepared> => {
      const kind = kindOf(kinds, step.kind);
      if (!kind) return { step, kind, config: null, prepared: null, title: "A step this Vulpes does not know", locked: { state: "locked", why: "unknown-kind" } };
      const parsed = kind.schema.safeParse(step.config);
      const title = (parsed.success && (parsed.data as { title?: string }).title) || kind.title;
      if (!parsed.success) return { step, kind, config: null, prepared: null, title, locked: { state: "locked", why: "not-ready" } };
      if (!kind.connected()) return { step, kind, config: parsed.data, prepared: null, title, locked: { state: "locked", why: "not-connected" } };
      return { step, kind, config: parsed.data, prepared: await kind.prepare(db, room, step, parsed.data), title, locked: null };
    }),
  );
}

/** What the steps' states make of the gate. */
export function decisionOf(states: StepState[]): GateDecision {
  if (!states.length) return { open: false, reason: "no-steps" };
  if (states.every((s) => s.state === "done")) return { open: true };
  const why = (w: string) => states.some((s) => s.state === "locked" && s.why === w);
  return { open: false, reason: why("unconfirmed") ? "unconfirmed" : why("unavailable") ? "unavailable" : "locked" };
}

/**
 * Whether a gated item opens for the person this view is of (0044): the live steps up to and including the
 * one the item names, all done. An item naming no step, or a step no longer live, needs every live step, so
 * it fails closed; no live steps at all is shut, as before.
 */
export function itemDecision(view: GateView, item: { opensAfterStepId?: string | null }): GateDecision {
  const at = item.opensAfterStepId ? view.steps.findIndex((s) => s.step.id === item.opensAfterStepId) : -1;
  return decisionOf((at < 0 ? view.steps : view.steps.slice(0, at + 1)).map((s) => s.state));
}

/** The gate for each of these invitees of the room (each must be the room's; any other is left out). */
export async function gateViews(db: DbOrTx, room: RoomRow, inviteeIds: string[], opts: ViewOptions = {}): Promise<Map<string, GateView>> {
  const now = opts.now ?? new Date();
  const kinds = opts.kinds ?? STEPS;
  const people = opts.visitor
    ? [opts.visitor]
    : inviteeIds.length
      ? await db.select({ id: invitees.id, email: invitees.email }).from(invitees).where(and(eq(invitees.organisationId, room.organisationId), eq(invitees.roomId, room.id), inArray(invitees.id, inviteeIds)))
      : [];
  const rows = await liveSteps(db, room);
  let steps = await prepareSteps(db, room, rows, kinds);

  let outcomes = new Map<string, Outcome>();
  if (opts.reconcile && !opts.visitor) {
    const targets: ReconcileTarget[] = steps
      .filter((p) => !p.locked && p.kind?.source)
      .flatMap((p) => (p.step.opensFor === "everyone" ? [null] : people.map((i) => i.id)).map((inviteeId) => ({ step: p.step, kind: p.kind!, inviteeId })));
    outcomes = await reconcileGaps(db, room, targets, { ...(typeof opts.reconcile === "object" ? opts.reconcile : {}), now });
    // A read keeps what its kind prepares from (the deal's document, its signatory), so a first view prepares again.
    if (targets.length) steps = await prepareSteps(db, room, rows, kinds);
  }

  const records = await loadRecords(db, steps.map((p) => p.step.id), people.map((i) => i.id));
  const out = new Map<string, GateView>();
  for (const invitee of people) {
    const views: StepView[] = steps.map((p) => {
      const outcome = p.kind?.source ? outcomes.get(targetKey(p.step.id, p.step.opensFor === "everyone" ? null : invitee.id)) : undefined;
      const state: StepState =
        p.locked ??
        (outcome && outcome !== "ok" ? { state: "locked", why: outcome } : p.kind!.evaluate({ step: p.step, config: p.config, prepared: p.prepared, room, invitee, records, now }));
      return { step: p.step, kind: p.kind, config: p.config, prepared: p.prepared, title: p.title, state };
    });
    const decision = decisionOf(views.map((v) => v.state));
    out.set(invitee.id, { steps: views, open: decision.open, current: views.find((v) => v.state.state !== "done") ?? null, decision });
  }
  return out;
}

/** The gate for one invitee of the room; a person not invited to it gets a shut gate with nothing to take. */
export async function gateView(db: DbOrTx, room: RoomRow, inviteeId: string, opts: ViewOptions = {}): Promise<GateView> {
  return (await gateViews(db, room, [inviteeId], opts)).get(inviteeId) ?? { steps: [], open: false, current: null, decision: { open: false, reason: "locked" } };
}
