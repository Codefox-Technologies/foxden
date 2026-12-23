"use server";

import { revalidatePath } from "next/cache";
import { OUTSIDE_SHARE_KINDS, OUTSIDE_SHARE_PRODUCTS } from "@codefox/shared/contracts/outside-shares.ts";
import type { ActionState } from "@codefox/shared/http/action";
import { ownerGate } from "@/lib/action-guard";
import { productName } from "@/lib/workspace-products";
import { stopSharedOutside } from "@/modules/outside-shares/service";

/**
 * Owners only, and never the demo. The app does the stopping and writes it in its own activity log under this
 * Owner's name.
 */
export async function stopSharedOutsideAction(_: ActionState, form: FormData): Promise<ActionState> {
  const gate = await ownerGate();
  if (!gate.ok) return gate.refusal;
  const app = OUTSIDE_SHARE_PRODUCTS.find((id) => id === form.get("app"));
  const kind = OUTSIDE_SHARE_KINDS.find((k) => k === form.get("kind"));
  const id = form.get("id");
  if (!app || !kind || typeof id !== "string" || !id || id.length > 200) return { error: "That is not something this page can stop." };
  const result = await stopSharedOutside({ app, kind, id, by: { email: gate.admin.email, name: gate.admin.name } });
  revalidatePath("/settings/company/shared-outside");
  if (result === "stopped") return { ok: true, notice: `Stopped in ${productName(app)}.` };
  if (result === "already") return { ok: true, notice: `It was already stopped in ${productName(app)}.` };
  if (result === "refused") return { error: `${productName(app)} cannot stop this from here. Open it in ${productName(app)} and stop it there.` };
  return { error: `${productName(app)} did not answer, so nothing was stopped. Try again in a minute.` };
}
