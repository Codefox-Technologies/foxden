import { sql } from "drizzle-orm";
import { z } from "zod/v3";
import { AI_OFF_WORDS } from "@codefox/shared/ai/mode.ts";
import type { Actor } from "@/lib/access/actor";
import { requireUiApproval } from "@/lib/access/capabilities";
import { DomainError, notFound } from "@/lib/core/errors";
import type { Id } from "@/lib/core/types";
import { one, toDate, type Tx } from "@/lib/db/tx";
import { AI_CAP_BOUNDS, DEFAULT_AI_CAPS, type AiFeature, type AiMode, type AiRefusal, type AiSettings } from "./contract";
import { aiDestinationWords, aiMode } from "./mode";
import { recordAiSwitch } from "@/lib/audit/switches";
import { aiSecurityEvent } from "./security-hook";

/**
 * Off on every workspace until an admin switches it on IN THE APP, recently signed in, even with a key
 * set. Every machine channel is refused, and no change-set operation exists for either switch, so no
 * proposal can carry one.
 * Switching on names the destination the admin was shown, which must be where data goes now. If the server
 * later sends elsewhere, calls refuse `ai_destination_changed` until an admin switches it on again.
 */

const DEFAULTS: AiSettings = {
  enabled: false,
  enabledMode: null,
  features: { column: true, step: true, assistant: true },
  caps: DEFAULT_AI_CAPS,
  updatedBy: null,
  updatedAt: null,
};

interface Row {
  enabled: boolean; enabled_mode: "gateway" | "direct" | null;
  column_enabled: boolean; step_enabled: boolean; assistant_enabled: boolean;
  column_daily_cap: number; step_daily_cap: number; assistant_minute_cap: number; assistant_daily_cap: number;
  output_tokens_fast: number; output_tokens_best: number; prompt_bytes_fast: number; prompt_bytes_best: number;
  updated_by: Id | null; updated_at: unknown;
}

function fromRow(r: Row): AiSettings {
  return {
    enabled: r.enabled,
    enabledMode: r.enabled_mode,
    features: { column: r.column_enabled, step: r.step_enabled, assistant: r.assistant_enabled },
    caps: {
      columnDaily: r.column_daily_cap, stepDaily: r.step_daily_cap,
      assistantPerMinute: r.assistant_minute_cap, assistantDaily: r.assistant_daily_cap,
      outputTokens: { fast: r.output_tokens_fast, best: r.output_tokens_best },
      promptBytes: { fast: r.prompt_bytes_fast, best: r.prompt_bytes_best },
    },
    updatedBy: r.updated_by,
    updatedAt: toDate(r.updated_at),
  };
}

export async function loadAiSettings(tx: Tx, workspaceId: Id, opts: { forUpdate?: boolean } = {}): Promise<AiSettings> {
  const r = await one<Row>(tx, sql`SELECT * FROM ai_setting WHERE workspace_id = ${workspaceId} ${opts.forUpdate ? sql`FOR UPDATE` : sql``}`);
  return r ? fromRow(r) : DEFAULTS;
}

/** Null when a call of `feature` may go out now. Asked before any quota or ledger row. */
export function admissionRefusal(s: AiSettings, feature: AiFeature, mode: AiMode): AiRefusal | null {
  const no = (code: AiRefusal["code"], message: string): AiRefusal => ({ ok: false, code, message, callId: null });
  if (mode === "off") return no("ai_off", AI_OFF_WORDS);
  if (!s.enabled) return no("ai_disabled", "AI is switched off for this workspace. A manager can switch it on in the AI settings.");
  if (s.enabledMode !== mode)
    return no("ai_destination_changed", `AI was switched on to send data to ${aiDestinationWords(s.enabledMode!)}. This server now sends it to ${aiDestinationWords(mode)}, so a manager must switch AI on again.`);
  if (!s.features[feature]) return no("feature_disabled", "This AI feature is switched off for this workspace.");
  return null;
}

const int = (bounds: readonly [number, number]) => z.number().int().min(bounds[0]).max(bounds[1]);
const byTier = (bounds: readonly [number, number]) => z.object({ fast: int(bounds).optional(), best: int(bounds).optional() }).strict();

export const AiSettingsPatch = z.object({
  enabled: z.boolean().optional(),
  /** The destination the admin was shown. Refused if it is not where data goes now. */
  confirmDestination: z.enum(["gateway", "direct"]).optional(),
  features: z.object({ column: z.boolean().optional(), step: z.boolean().optional(), assistant: z.boolean().optional() }).strict().optional(),
  caps: z.object({
    columnDaily: int(AI_CAP_BOUNDS.columnDaily).optional(),
    stepDaily: int(AI_CAP_BOUNDS.stepDaily).optional(),
    assistantPerMinute: int(AI_CAP_BOUNDS.assistantPerMinute).optional(),
    assistantDaily: int(AI_CAP_BOUNDS.assistantDaily).optional(),
    outputTokens: byTier(AI_CAP_BOUNDS.outputTokens).optional(),
    promptBytes: byTier(AI_CAP_BOUNDS.promptBytes).optional(),
  }).strict().optional(),
}).strict();
export type AiSettingsPatch = z.infer<typeof AiSettingsPatch>;

export async function setAiSettings(tx: Tx, actor: Actor, input: AiSettingsPatch): Promise<AiSettings> {
  requireUiApproval(actor);
  const parsed = AiSettingsPatch.safeParse(input);
  if (!parsed.success) throw new DomainError("validation", "Those AI settings aren't valid.", { issues: parsed.error.issues });
  const patch = parsed.data;
  const ws = actor.principal.workspaceId;

  let enabledMode: "gateway" | "direct" | null | undefined;
  if (patch.enabled === true) {
    const mode = aiMode();
    if (mode === "off") throw new DomainError("validation", `AI can't be switched on: ${AI_OFF_WORDS}.`, { code: "ai_off" });
    if (patch.confirmDestination !== mode)
      throw new DomainError("validation", `Data would go to ${aiDestinationWords(mode)}. Confirm that destination to switch AI on.`, { code: "confirm_destination", destination: mode });
    enabledMode = mode;
  } else if (patch.enabled === false) {
    enabledMode = null;
  }

  await tx.execute(sql`INSERT INTO ai_setting (workspace_id) VALUES (${ws}) ON CONFLICT (workspace_id) DO NOTHING`);
  const cur = await loadAiSettings(tx, ws, { forUpdate: true });
  const f = { ...cur.features, ...patch.features };
  const c = patch.caps ?? {};
  const caps = {
    columnDaily: c.columnDaily ?? cur.caps.columnDaily,
    stepDaily: c.stepDaily ?? cur.caps.stepDaily,
    assistantPerMinute: c.assistantPerMinute ?? cur.caps.assistantPerMinute,
    assistantDaily: c.assistantDaily ?? cur.caps.assistantDaily,
    outputTokens: { ...cur.caps.outputTokens, ...c.outputTokens },
    promptBytes: { ...cur.caps.promptBytes, ...c.promptBytes },
  };
  const enabled = enabledMode === undefined ? cur.enabled : enabledMode !== null;
  const mode = enabledMode === undefined ? cur.enabledMode : enabledMode;
  await tx.execute(sql`
    UPDATE ai_setting SET
      enabled = ${enabled}, enabled_mode = ${mode},
      column_enabled = ${f.column}, step_enabled = ${f.step}, assistant_enabled = ${f.assistant},
      column_daily_cap = ${caps.columnDaily}, step_daily_cap = ${caps.stepDaily},
      assistant_minute_cap = ${caps.assistantPerMinute}, assistant_daily_cap = ${caps.assistantDaily},
      output_tokens_fast = ${caps.outputTokens.fast}, output_tokens_best = ${caps.outputTokens.best},
      prompt_bytes_fast = ${caps.promptBytes.fast}, prompt_bytes_best = ${caps.promptBytes.best},
      updated_by = ${actor.principal.id}, updated_at = now()
    WHERE workspace_id = ${ws}`);
  await recordAiSwitch(tx, actor, { enabled: cur.enabled, destination: cur.enabledMode }, { enabled, destination: mode });
  return loadAiSettings(tx, ws);
}

export async function aiExternalSendOptedIn(tx: Tx, automationId: Id): Promise<boolean> {
  return !!(await one(tx, sql`SELECT 1 FROM automation_ai_external_send WHERE automation_id = ${automationId}`));
}

/**
 * Lets an automation's sends carry ai_step text: an admin, in the app, recently signed in. Never a machine
 * channel, and no change-set operation carries it.
 */
export async function setAiExternalSend(tx: Tx, actor: Actor, input: { automation: string; enabled: boolean }): Promise<void> {
  requireUiApproval(actor);
  const ws = actor.principal.workspaceId;
  const a = await one<{ id: Id }>(tx, sql`SELECT id FROM automation WHERE workspace_id = ${ws} AND key = ${input.automation} AND archived_at IS NULL`);
  if (!a) throw notFound("automation");
  // An automation on a private board the admin can't read is not_found, exactly like a key that doesn't
  // exist.
  const { visibleAutomation } = await import("@/lib/automations/view/visible");
  await visibleAutomation(tx, actor, a.id);
  const changed = input.enabled
    ? await one(tx, sql`
      INSERT INTO automation_ai_external_send (automation_id, workspace_id, enabled_by) VALUES (${a.id}, ${ws}, ${actor.principal.id})
      ON CONFLICT (automation_id) DO NOTHING RETURNING automation_id`)
    : await one(tx, sql`DELETE FROM automation_ai_external_send WHERE automation_id = ${a.id} RETURNING automation_id`);
  if (changed) await aiSecurityEvent(tx, { kind: input.enabled ? "ai_external_send.enabled" : "ai_external_send.disabled", actor, subjectRef: input.automation });
}
