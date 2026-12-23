"use server";

import { requirePageActor } from "@/lib/auth/page";
import { setAiSettings } from "@/lib/ai/settings";
import { checkAiConnection, getAiStatus, type AiStatus } from "@/lib/ai/status";
import { withCommandTx } from "@/lib/db/tx";
import { toUiError, type UiState } from "@/lib/ui/run";

/**
 * setAiSettings decides everything: an admin, in the app, recently signed in; switching on names the
 * destination the page showed.
 */
export async function saveAiSettingsAction(patch: unknown): Promise<UiState<AiStatus>> {
  try {
    const actor = await requirePageActor("/settings/workspace");
    await withCommandTx((tx) => setAiSettings(tx, actor, patch as never));
    return { ok: true, data: await getAiStatus(actor) };
  } catch (e) { return toUiError(e); }
}

/** Nothing asks the gateway on its own while AI is off. */
export async function checkAiConnectionAction(): Promise<UiState<AiStatus>> {
  try {
    const actor = await requirePageActor("/settings/workspace");
    return { ok: true, data: await checkAiConnection(actor) };
  } catch (e) { return toUiError(e); }
}
