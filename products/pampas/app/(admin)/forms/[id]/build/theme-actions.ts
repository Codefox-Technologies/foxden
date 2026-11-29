"use server";

import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import type { Theme } from "@codefoxai/pampas-core";
import { writeAudit } from "@/lib/audit/write";
import { requirePageUser } from "@/lib/auth/require-page-user";
import { db } from "@/lib/db/client";
import { themePresets } from "@/lib/db/schema";
import { saveThemePreset } from "@/lib/forms/theme-presets";

const PRESET_ID = /^tpr_[0-9A-Za-z]{16}$/;

export async function savePresetAction(
  name: string,
  theme: Theme,
): Promise<{ id: string } | { error: string }> {
  const user = await requirePageUser("/forms");
  try {
    // The shared path (MCP's save_theme_preset calls it too).
    const result = await saveThemePreset({ type: "user", id: user.id }, user.id, name, theme);
    if (!result.ok) {
      if (result.code === "name_required") return { error: "Enter a preset name." };
      if (result.code === "name_too_long") return { error: "Use a preset name up to 120 characters." };
      if (result.code === "theme_invalid") return { error: "The theme is invalid." };
      return { error: "A preset with that name already exists." };
    }
    revalidatePath("/forms", "layout");
    return { id: result.id };
  } catch {
    return { error: "The preset could not be saved. Try again." };
  }
}

export async function deletePresetAction(id: string): Promise<{ error?: string }> {
  const user = await requirePageUser("/forms");
  if (typeof id !== "string" || !PRESET_ID.test(id)) {
    return { error: "The preset could not be found." };
  }

  try {
    const deleted = await db.transaction(async (tx) => {
      const rows = await tx
        .delete(themePresets)
        .where(eq(themePresets.id, id))
        .returning({ id: themePresets.id });
      if (rows.length === 0) return false;
      await writeAudit(tx, {
        actor: { type: "user", id: user.id },
        action: "theme_preset.delete",
        targetType: "theme_preset",
        targetId: id,
      });
      return true;
    });
    if (!deleted) return { error: "The preset could not be found." };
    revalidatePath("/forms", "layout");
    return {};
  } catch {
    return { error: "The preset could not be deleted. Try again." };
  }
}
