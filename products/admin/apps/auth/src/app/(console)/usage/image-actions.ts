"use server";

import { revalidatePath } from "next/cache";
import { appIdSchema } from "@codefox/shared/contracts/events.ts";
import type { ActionState } from "@codefox/shared/http/action";
import { appDisplayName } from "@/components/app-mark";
import { db } from "@/db/client";
import { ownerGate } from "@/lib/action-guard";
import { setAppImagesEnabled } from "@/modules/llm/limits";
import { offersImages } from "@/modules/llm/readiness";

/**
 * Only a product offered pictures has this switch. While it is off `/api/llm/image` answers `images_disabled`
 * and `/api/llm/status` says the tier is not configured, so the product hides its picture control.
 */
export async function updateLlmImagesAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const gate = await ownerGate();
  if (!gate.ok) return gate.refusal;
  const parsed = appIdSchema.safeParse(form.get("app"));
  if (!parsed.success || !offersImages(parsed.data)) return { error: "This product makes no pictures." };
  const value = form.get("imagesEnabled");
  if (value !== "true" && value !== "false") return { error: "Choose on or off for pictures." };
  const app = parsed.data;
  const imagesEnabled = value === "true";
  await setAppImagesEnabled(db, { app, imagesEnabled, actorIdentityId: gate.admin.identityId });
  revalidatePath("/usage");
  revalidatePath(`/usage/${app}`);
  return {
    ok: true,
    notice: imagesEnabled
      ? `Pictures are on for ${appDisplayName(app)}.`
      : `Pictures are off for ${appDisplayName(app)}: it makes none until they are turned back on.`,
  };
}
