"use server";

import { z } from "zod/v3";
import { requirePageActor } from "@/lib/auth/page";
import { aiColumnContext, type AiColumnContext } from "@/lib/ai/columns/ui";
import { recomputeAiColumn, recomputeAiValue } from "@/lib/ai/columns/commands";
import { toUiError, type UiState } from "@/lib/ui/run";

/** The definition itself is a change set (configureBoardAction). */
const KEY = z.string().regex(/^[a-z][a-z0-9_]{0,62}$/);
const BAD = { error: "That request wasn't understood." } as const;

export async function aiColumnContextAction(input: unknown): Promise<UiState<AiColumnContext>> {
  const p = z.object({ board: KEY, field: KEY.optional() }).strict().safeParse(input);
  if (!p.success) return BAD;
  try {
    return { ok: true, data: await aiColumnContext(await requirePageActor(), p.data) };
  } catch (e) { return toUiError(e); }
}

export async function recomputeAiColumnAction(input: unknown): Promise<UiState<{ queued: number }>> {
  const p = z.object({ board: KEY, field: KEY, scope: z.enum(["missing", "failed", "stale", "all"]) }).strict().safeParse(input);
  if (!p.success) return BAD;
  try {
    const actor = await requirePageActor();
    const ctx = await aiColumnContext(actor, { board: p.data.board, field: p.data.field });
    return { ok: true, data: await recomputeAiColumn(actor, { fieldId: ctx.fieldId!, scope: p.data.scope }) };
  } catch (e) { return toUiError(e); }
}

export async function recomputeAiValueAction(input: unknown): Promise<UiState<null>> {
  const p = z.object({ recordId: z.string().uuid(), field: KEY }).strict().safeParse(input);
  if (!p.success) return BAD;
  try {
    await recomputeAiValue(await requirePageActor(), p.data);
    return { ok: true, data: null };
  } catch (e) { return toUiError(e); }
}
