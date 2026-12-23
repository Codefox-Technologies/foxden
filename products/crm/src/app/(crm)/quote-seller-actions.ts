"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/db/client";
import { requireAdmin } from "@/lib/session";
import { actionError, type ActionState } from "@codefox/shared/http/action";
import { updateBrand } from "@/modules/brands/service";
import { setSetting } from "@/modules/settings/registry";

export async function saveQuoteSellerAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const admin = await requireAdmin();
  try {
    await db.transaction(async (tx) => {
      await setSetting(tx, "quote_seller_details", String(form.get("details") ?? ""), admin.id);
      await updateBrand(tx, String(form.get("brandId") ?? ""), { logoUrl: String(form.get("logoUrl") ?? "").trim() || null }, admin.id);
    });
  } catch (err) {
    return actionError(err, "Could not save the seller details.");
  }
  revalidatePath("/quotes", "layout");
  return {};
}
