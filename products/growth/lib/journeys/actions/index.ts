import type { Tx } from "@/lib/db/client";
import type { journeyEnrolments, StepRunOutcome } from "@/lib/db/schema";
import type { BranchStep, EmailStep, EndStep, JourneyDefinition, SplitStep, Step, WaitForStep, WaitStep } from "../definition";
import type { JourneyRow } from "../journeys";
import { fennecTaskAction } from "./fennec-task";
import { fieldAction } from "./field";
import { notifyAction } from "./notify";
import { outreachAction } from "./outreach";
import { tagAction } from "./tag";
import { topicOffAction } from "./topic-off";
import { topicOnAction } from "./topic-on";
import { webhookAction } from "./webhook";

/**
 * `run` is called inside the person's move, in their transaction, once their step run is claimed. A `detail` is a
 * word, never data. An action never makes the person wait: what is `queued` is settled by its own job.
 */

export type ActionStep = Exclude<Step, EmailStep | WaitStep | BranchStep | SplitStep | EndStep | WaitForStep>;
export type ActionKind = ActionStep["kind"];

export type Enrolment = typeof journeyEnrolments.$inferSelect;

export interface ActionCtx {
  now: Date;
  journey: JourneyRow;
  def: JourneyDefinition;
}

export interface ActionDone {
  outcome: Extract<StepRunOutcome, "done" | "unchanged" | "queued" | "skipped" | "failed">;
  /** A word for why it was skipped or failed (`tags_full`, `member_gone`): never data. */
  detail?: string | null;
}

export interface ActionModule<S extends ActionStep = ActionStep> {
  run(tx: Tx, enrolment: Enrolment, step: S, ctx: ActionCtx): Promise<ActionDone>;
}

export const ACTIONS: { [K in ActionKind]: ActionModule<Extract<ActionStep, { kind: K }>> } = {
  tag: tagAction,
  topic_off: topicOffAction,
  topic_on: topicOnAction,
  field: fieldAction,
  notify: notifyAction,
  fennec_task: fennecTaskAction,
  webhook: webhookAction,
  outreach: outreachAction,
};

export const isAction = (step: Step): step is ActionStep => step.kind in ACTIONS;

export function runAction(tx: Tx, enrolment: Enrolment, step: ActionStep, ctx: ActionCtx): Promise<ActionDone> {
  return (ACTIONS[(step as Step).kind as ActionKind] as ActionModule).run(tx, enrolment, step, ctx);
}
