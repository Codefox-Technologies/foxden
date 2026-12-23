"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/db/client";
import { requireAdmin } from "@/lib/session";
import { actionError } from "@codefox/shared/http/action";
import { parseAmountToCentimes } from "@/common/money";
import { writeAudit } from "@/modules/activities/service";
import { presetByKey } from "@/modules/dashboards/presets";
import { setCallTarget, setTarget } from "@/modules/targets/service";

export interface TargetState {
  error?: string;
  saved?: "created" | "updated";
}

/**
 * Admin-only and audited, matching the `set_target` MCP tool. The amount arrives in major units;
 * `parseAmountToCentimes` throws rather than rounding.
 */
export async function setTargetAction(
  _prev: TargetState,
  formData: FormData,
): Promise<TargetState> {
  const user = await requireAdmin();
  const scope = String(formData.get("scope") ?? "team");
  const ownerId = scope === "team" ? null : String(formData.get("ownerId") ?? "") || null;
  if (scope === "rep" && !ownerId) return { error: "Pick a rep, or set the team target." };

  const period = String(formData.get("period") ?? "month") as "month" | "quarter" | "year";
  const periodStart = String(formData.get("periodStart") ?? "");
  // Not narrowed here: `setTarget` resolves it (blank = the instance's default) and refuses an unlisted
  // currency out loud.
  const currency = String(formData.get("currency") ?? "");

  let targetValueCentimes: string;
  try {
    const centimes = parseAmountToCentimes(String(formData.get("amount") ?? ""));
    if (centimes < 0n) return { error: "A target cannot be negative." };
    targetValueCentimes = centimes.toString();
  } catch {
    return { error: "Enter the target as a number, e.g. 250000 or 250 000.50." };
  }

  try {
    const { created } = await db.transaction(async (tx) => {
      const r = await setTarget(tx, {
        ownerId,
        period,
        periodStart,
        targetValueCentimes,
        currency,
      });
      await writeAudit(tx, {
        actorUserId: user.id,
        action: "target.set",
        entityType: "sales_target",
        entityId: r.targetId,
        after: { ownerId, period, periodStart, targetValueCentimes, currency },
      });
      return r;
    });
    revalidatePath("/settings/targets");
    // The dashboard must not keep showing "no target set".
    revalidatePath("/reports");
    return { saved: created ? "created" : "updated" };
  } catch (err) {
    return actionError(err, "Could not save that target.");
  }
}

/** Calls a day or a week, for the team or a rep. Admin-only and audited like `set_call_target`. */
export async function setCallTargetAction(
  _prev: TargetState,
  formData: FormData,
): Promise<TargetState> {
  const user = await requireAdmin();
  const ownerId = formData.get("scope") === "rep" ? String(formData.get("ownerId") ?? "") || null : null;
  if (formData.get("scope") === "rep" && !ownerId) return { error: "Pick a rep, or set the team target." };
  const period = formData.get("period") === "week" ? "week" : "day";
  const raw = String(formData.get("calls") ?? "").trim();
  // Blank is not 0: 0 retires a target.
  const calls = raw === "" ? Number.NaN : Number(raw);
  if (!Number.isInteger(calls) || calls < 0 || calls > 10_000) {
    return { error: "Enter a whole number of calls from 0 to 10000." };
  }
  try {
    const { created } = await db.transaction(async (tx) => {
      const r = await setCallTarget(tx, { ownerId, period, calls });
      await writeAudit(tx, {
        actorUserId: user.id,
        action: "call_target.set",
        entityType: "call_target",
        entityId: r.targetId,
        after: { ownerId, period, calls },
      });
      return r;
    });
    revalidatePath("/settings/targets");
    revalidatePath("/");
    return { saved: created ? "created" : "updated" };
  } catch (err) {
    return actionError(err, "Could not save that calling target.");
  }
}

/**
 * A report preset's key, a value and a period, for the team or a person; a money measure in the currency
 * picked. 0 removes it. Admin-only and audited like `set_target { measure }`.
 */
export async function setMeasureTargetAction(
  _prev: TargetState,
  formData: FormData,
): Promise<TargetState> {
  const user = await requireAdmin();
  const ownerId = formData.get("scope") === "rep" ? String(formData.get("ownerId") ?? "") || null : null;
  if (formData.get("scope") === "rep" && !ownerId) return { error: "Pick a rep, or set the team target." };
  const key = String(formData.get("measure") ?? "");
  const preset = presetByKey(key);
  if (!preset) return { error: "Pick what the target counts." };
  const period = String(formData.get("period") ?? "");
  if (!(["day", "week", "month", "quarter", "year"] as const).includes(period as never)) return { error: "Pick a period." };
  const raw = String(formData.get("value") ?? "").trim().replace(/[\s,]/g, "");
  // Blank is not 0: 0 retires a target.
  const targetValue = raw === "" ? Number.NaN : Number(raw);
  if (!Number.isFinite(targetValue) || targetValue < 0) return { error: "Enter the target as a number, 0 or more." };
  const currency = String(formData.get("currency") ?? "").trim();
  const query = preset.config.query as { measure?: Record<string, unknown> };
  const measure = currency && query.measure ? { ...query, measure: { ...query.measure, currency } } : key;
  try {
    const { created } = await db.transaction(async (tx) => {
      const r = await setTarget(tx, { ownerId, period: period as "day", measure, targetValue });
      await writeAudit(tx, {
        actorUserId: user.id,
        action: "target.set",
        entityType: "sales_target",
        entityId: r.targetId,
        after: { ownerId, period, measure, targetValue },
      });
      return r;
    });
    revalidatePath("/");
    revalidatePath("/settings/targets");
    return { saved: created ? "created" : "updated" };
  } catch (err) {
    return actionError(err, "Could not save that target.");
  }
}
