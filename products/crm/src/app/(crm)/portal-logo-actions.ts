"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/db/client";
import { requireAdmin } from "@/lib/session";
import { actionError, type ActionState } from "@codefox/shared/http/action";
import { listBrands, updateBrand } from "@/modules/brands/service";

/**
 * The partner portal's logo (PART-15, the configuration plan's Day 6): the
 * logo of the brand the portal is named after (the oldest, `portalOwnerName`),
 * which the sign-in screen shows instead of Fennec's fox. The same column the
 * quote's seller pencil and update_brand logoUrl write, with their rules.
 */
export async function savePortalLogoAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const admin = await requireAdmin();
  try {
    const [owner] = await listBrands(db);
    if (!owner) return { error: "This workspace has no brand yet." };
    await db.transaction((tx) => updateBrand(tx, owner.id, { logoUrl: String(form.get("logoUrl") ?? "").trim() || null }, admin.id));
  } catch (err) {
    return actionError(err, "Could not save the logo.");
  }
  revalidatePath("/portal", "layout");
  revalidatePath("/partners", "layout");
  return {};
}
