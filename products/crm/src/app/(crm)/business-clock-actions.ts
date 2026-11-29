"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/db/client";
import { requireAdmin } from "@/lib/session";
import { actionError, type ActionState } from "@codefox/shared/http/action";
import { setSetting } from "@/modules/settings/registry";

/**
 * The business time zone and dialling region, chosen on screen where the box
 * does not set them (Anselm: a fresh install is asked, never silently
 * Dubai), the working week, hours and holidays (Corwin) and the day the
 * week starts on. The same
 * write as set_setting; a field the box pins is not posted.
 */
export async function setBusinessClockAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const admin = await requireAdmin();
  try {
    await db.transaction(async (tx) => {
      if (form.has("timeZone")) await setSetting(tx, "business_timezone", form.get("timeZone"), admin.id);
      if (form.has("phoneRegion")) await setSetting(tx, "phone_region", form.get("phoneRegion"), admin.id);
      if (form.has("weekShown")) await setSetting(tx, "business_week", form.getAll("week").map(String), admin.id);
      if (form.has("hoursStart")) await setSetting(tx, "business_hours", `${form.get("hoursStart")}-${form.get("hoursEnd")}`, admin.id);
      if (form.has("holidays")) await setSetting(tx, "business_holidays", form.get("holidays"), admin.id);
      if (form.has("weekStart")) await setSetting(tx, "business_week_start", form.get("weekStart"), admin.id);
    });
  } catch (err) {
    return actionError(err, "Could not save that.");
  }
  revalidatePath("/", "layout");
  return {};
}
