import { ThemeSchema } from "@codefoxai/pampas-core";
import { isUniqueViolation } from "@codefox/shared/http/action";
import { writeAudit, type Actor } from "@/lib/audit/write";
import { env } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { themePresets } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { sanitizeCss } from "@/lib/sanitize/css";

export const PRESET_NAME_MAX = 120;

export type SavePresetResult =
  | { ok: true; id: string }
  | { ok: false; code: "name_required" | "name_too_long" | "theme_invalid" | "name_taken" };

/**
 * Save a theme as a named preset every form's builder can apply. The theme is validated and its custom CSS
 * sanitized exactly as a form's own theme is; the name is unique. The builder's Save preset and MCP's
 * save_theme_preset save through this one function.
 */
export async function saveThemePreset(
  actor: Actor,
  createdBy: string,
  name: unknown,
  theme: unknown,
  auditMeta?: Record<string, string | number | boolean | null>,
): Promise<SavePresetResult> {
  const trimmedName = typeof name === "string" ? name.trim() : "";
  if (!trimmedName) return { ok: false, code: "name_required" };
  if (trimmedName.length > PRESET_NAME_MAX) return { ok: false, code: "name_too_long" };

  const parsed = ThemeSchema.safeParse(theme);
  if (!parsed.success) return { ok: false, code: "theme_invalid" };
  const config = env();
  const cssResult = sanitizeCss(parsed.data.customCss, [config.FORMS_ORIGIN, config.BASE_URL]);
  const sanitizedTheme = { ...parsed.data, customCss: cssResult.css };

  try {
    const id = newId("tpr");
    await db.transaction(async (tx) => {
      await tx.insert(themePresets).values({ id, name: trimmedName, theme: sanitizedTheme, createdBy });
      await writeAudit(tx, {
        actor,
        action: "theme_preset.create",
        targetType: "theme_preset",
        targetId: id,
        meta: { name: trimmedName, ...auditMeta },
      });
    });
    return { ok: true, id };
  } catch (error) {
    // db.transaction wraps the postgres error; isUniqueViolation walks .cause.
    if (isUniqueViolation(error)) return { ok: false, code: "name_taken" };
    throw error;
  }
}
