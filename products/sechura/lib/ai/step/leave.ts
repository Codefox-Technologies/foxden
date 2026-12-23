import { sql } from "drizzle-orm";
import { aiTextMayLeave } from "@/lib/ai/contract";
import { aiExternalSendOptedIn } from "@/lib/ai/settings";
import { DomainError } from "@/lib/core/errors";
import type { Id } from "@/lib/core/types";
import { one, type Tx } from "@/lib/db/tx";
import { emailTemplate } from "@/lib/inbound/endpoints";
import type { ActionT } from "@/lib/automations/contract";
import type { Plan } from "@/lib/automations/engine/plan";
import { aiTextOfValues, aiTextReads, type ReadAt } from "./marks";

/**
 * AI text leaves the workspace only through an automation opted in to external sends AND only when every
 * model that wrote it is evaluated. That covers an ai_step's answer, a marked value from ANY automation,
 * an AI column's value, anything computed from them, and a generated document that prints one. What a
 * person reviews (a held draft, a comment) is not an external send.
 * Asked twice: by the engine before a fresh send, and by the adapters in the very snapshot they render
 * from, which decides: that also covers a retry, a resend and a template edited in between.
 */
export const AI_EXTERNAL_SEND = "ai_external_send";

const MESSAGES = {
  optIn: "This step would send AI-written text out of the workspace, and this automation isn't allowed to: a manager can allow it on the automation's page.",
  evaluated: "This step would send AI-written text out of the workspace, and a model that wrote it isn't an evaluated one, so it can't go out unreviewed.",
};

async function sendTexts(tx: Tx, workspaceId: Id, action: ActionT): Promise<Record<string, unknown> | null> {
  if (action.kind === "call_webhook") return action.body ?? {};
  if (action.kind !== "send_email") return null;
  const t = await emailTemplate(tx, workspaceId, action.template);
  return t ? { subject: t.subject, body: t.body } : {};
}

export async function aiExternalSendRefusal(
  tx: Tx, run: { id: Id; workspace_id: Id; automation_id: Id }, plan: Plan, subject: ReadAt["subject"], action: ActionT,
): Promise<{ code: typeof AI_EXTERNAL_SEND; message: string } | null> {
  const texts = await sendTexts(tx, run.workspace_id, action);
  if (!texts) return null;
  const read = await aiTextReads({ tx, workspaceId: run.workspace_id, runId: run.id, plan, subject }, texts);
  if (!read.size) return null;
  const optedIn = await aiExternalSendOptedIn(tx, run.automation_id);
  const evaluated = [...read.values()].every((t) => t.evaluated);
  if (aiTextMayLeave({ optedIn, evaluated })) return null;
  return { code: AI_EXTERNAL_SEND, message: optedIn ? MESSAGES.evaluated : MESSAGES.optIn };
}

/** Throws reason `ai_external_send` before anything is rendered or sent. */
export async function assertAiTextMayLeave(tx: Tx, at: { runId: Id; subject: ReadAt["subject"] }, action: ActionT): Promise<void> {
  const run = await one<{ id: Id; workspace_id: Id; automation_id: Id; version: number }>(tx, sql`
    SELECT id, workspace_id, automation_id, version FROM automation_run WHERE id = ${at.runId}`);
  if (!run) return;
  const v = await one<{ plan: Plan }>(tx, sql`SELECT plan FROM automation_version WHERE automation_id = ${run.automation_id} AND version = ${run.version}`);
  const no = await aiExternalSendRefusal(tx, run, v?.plan ?? { nodes: [] }, at.subject, action);
  if (no) throw new DomainError("validation", no.message, { reason: AI_EXTERNAL_SEND });
}

/**
 * Recorded when the document is rendered: the PDF never changes, so a later recompute by an evaluated
 * model doesn't vouch for it. Null when it prints no AI text. `keys` is every field key the template
 * prints.
 */
export interface DocumentAiText { evaluated: boolean; fields: string[] }
export async function documentAiText(tx: Tx, workspaceId: Id, recordIds: Id[], keys: ReadonlySet<string>): Promise<DocumentAiText | null> {
  if (!keys.size || !recordIds.length) return null;
  const read = await aiTextOfValues(tx, workspaceId, new Map(recordIds.map((r) => [r, keys])));
  if (!read.size) return null;
  return {
    evaluated: [...read.values()].every((t) => t.evaluated),
    fields: [...new Set([...read.keys()].map((k) => k.slice(k.indexOf(":") + 1)))].sort(),
  };
}

