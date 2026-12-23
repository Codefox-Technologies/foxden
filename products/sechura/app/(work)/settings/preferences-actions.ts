"use server";

import { z } from "zod/v3";
import { requirePageActor } from "@/lib/auth/page";
import { setPreference } from "@/lib/core/preferences/store";
import { withCommandTx } from "@/lib/db/tx";
import { toUiError, type UiState } from "@/lib/ui/run";
import { presenceChoiceChanged } from "@/lib/live/runtime";

/** What a key may hold is checked in lib/core/preferences. */
export async function setPreferenceAction(key: unknown, value: unknown): Promise<UiState<null>> {
  const k = z.string().min(1).max(320).safeParse(key);
  if (!k.success) return { error: "That request wasn't understood." };
  const actor = await requirePageActor();
  try {
    await withCommandTx((tx) => setPreference(tx, actor, k.data, value === undefined ? null : value));
    if (k.data === "presence") await presenceChoiceChanged(actor.principal.id);
    return { ok: true, data: null };
  } catch (e) {
    return toUiError(e);
  }
}
