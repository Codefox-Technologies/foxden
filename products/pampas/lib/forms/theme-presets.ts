import { and, eq } from "drizzle-orm";
import { ThemeSchema, type Theme } from "@codefoxai/pampas-core";
import { isUniqueViolation } from "@codefox/shared/http/action";
import { writeAudit, type Actor } from "@/lib/audit/write";
import { env } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { themePresets } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { sanitizeCss } from "@/lib/sanitize/css";

export type ThemePreset = typeof themePresets.$inferSelect;

const PRESET_NAME_MAX = 120;

type SavePresetResult =
  /** `stripped`: how many rules of its CSS were left out. */
  | { ok: true; id: string; stripped: number }
  | { ok: false; code: "name_required" | "name_too_long" | "theme_invalid" | "name_taken" };

/** A preset's name and theme as they are stored: the theme validated and its custom CSS sanitized, exactly as a form's own is. */
function checkPreset(name: unknown, theme: unknown): { ok: true; name: string; theme: Theme; stripped: number } | Extract<SavePresetResult, { ok: false }> {
  const trimmedName = typeof name === "string" ? name.trim() : "";
  if (!trimmedName) return { ok: false, code: "name_required" };
  if (trimmedName.length > PRESET_NAME_MAX) return { ok: false, code: "name_too_long" };

  const parsed = ThemeSchema.safeParse(theme);
  if (!parsed.success) return { ok: false, code: "theme_invalid" };
  const config = env();
  const cssResult = sanitizeCss(parsed.data.customCss, [config.FORMS_ORIGIN, config.BASE_URL]);
  return { ok: true, name: trimmedName, theme: { ...parsed.data, customCss: cssResult.css }, stripped: cssResult.stripped.length };
}

export async function saveThemePreset(
  actor: Actor,
  createdBy: string,
  name: unknown,
  theme: unknown,
  auditMeta?: Record<string, string | number | boolean | null>,
): Promise<SavePresetResult> {
  const checked = checkPreset(name, theme);
  if (!checked.ok) return checked;
  try {
    const id = newId("tpr");
    await db.transaction(async (tx) => {
      await tx.insert(themePresets).values({ id, name: checked.name, theme: checked.theme, createdBy });
      await writeAudit(tx, {
        actor,
        action: "theme_preset.create",
        targetType: "theme_preset",
        targetId: id,
        meta: { name: checked.name, ...auditMeta },
      });
    });
    return { ok: true, id, stripped: checked.stripped };
  } catch (error) {
    // db.transaction wraps the postgres error; isUniqueViolation walks .cause.
    if (isUniqueViolation(error)) return { ok: false, code: "name_taken" };
    throw error;
  }
}

/** Change a saved preset, if it is still `was` (`changed` when it is not, or is gone). Forms that used it keep the theme they took. */
export async function updateThemePreset(
  actor: Actor,
  was: Pick<ThemePreset, "id" | "name" | "theme">,
  name: unknown,
  theme: unknown,
  auditMeta?: Record<string, string | number | boolean | null>,
): Promise<SavePresetResult | { ok: false; code: "changed" }> {
  const checked = checkPreset(name, theme);
  if (!checked.ok) return checked;
  try {
    const saved = await db.transaction(async (tx) => {
      const rows = await tx
        .update(themePresets)
        .set({ name: checked.name, theme: checked.theme })
        .where(and(eq(themePresets.id, was.id), eq(themePresets.name, was.name), eq(themePresets.theme, was.theme)))
        .returning({ id: themePresets.id });
      if (rows.length === 0) return false;
      await writeAudit(tx, { actor, action: "theme_preset.update", targetType: "theme_preset", targetId: was.id, meta: { name: checked.name, ...auditMeta } });
      return true;
    });
    return saved ? { ok: true, id: was.id, stripped: checked.stripped } : { ok: false, code: "changed" };
  } catch (error) {
    if (isUniqueViolation(error)) return { ok: false, code: "name_taken" };
    throw error;
  }
}

/** Delete a preset, given `was` only if it is still that; forms that used it keep the theme they took. False when there is none. */
export async function deleteThemePreset(
  actor: Actor,
  id: string,
  auditMeta?: Record<string, string | number | boolean | null>,
  was?: Pick<ThemePreset, "name" | "theme">,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const rows = await tx.delete(themePresets)
      .where(and(eq(themePresets.id, id), was && eq(themePresets.name, was.name), was && eq(themePresets.theme, was.theme)))
      .returning({ id: themePresets.id });
    if (rows.length === 0) return false;
    await writeAudit(tx, { actor, action: "theme_preset.delete", targetType: "theme_preset", targetId: id, meta: auditMeta });
    return true;
  });
}
