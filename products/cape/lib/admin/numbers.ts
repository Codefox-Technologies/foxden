import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod/v3";
import { db } from "@/lib/db/client";
import { numbers } from "@/lib/db/schema/scope";
import { numberPrompts, prompts } from "@/lib/db/schema/prompts";
import { MENU_TEMPLATES, validateNumberRouting, type MenuTemplate } from "@/lib/engine/plan/menu";
import { driverConfig } from "@/lib/driver/config";
import type { DriverId } from "@/lib/driver/types";
import { PROMPT_SLOTS, type PromptSlot } from "@/lib/prompts/slots";
import { slotsOf } from "@/lib/prompts/library";
import { logAccess } from "./access-log";
import { revalidateOpenAi } from "@/lib/ai/facts";
import { lockAiPolicy } from "@/lib/ai/policy";
import { issuesOf, type Issue } from "./http";

/**
 * Numbers (`03` §3.2, §3.3 template mode; `00` §5 M1: "Numbers with brand +
 * greeting; IVR templates"). The template and its settings are validated by
 * the one schema the engine uses (`lib/engine/plan/menu.ts`), so an admin
 * cannot save a menu the engine would refuse at call time.
 *
 * 0078: `prompts` says which library prompt each caller-facing slot plays
 * (`lib/prompts/*`); a slot with none keeps the number's own text, then the
 * product's default wording.
 */
export interface AdminNumber {
  id: string; e164: string; label: string | null; greeting: string | null;
  menuTemplate: MenuTemplate; menuSettings: Record<string, unknown> | null; recordCalls: boolean;
  /** 0040 (plan 05 A1): this number's calls may go to AI, when the tenant's AI policy is on. */
  aiEnabled: boolean;
  /** 0094: the welcome and the hold music; off, a waiting caller hears ringing. */
  callerIntro: boolean;
  /** 0019: read-only; the instance's driver (`05` ID-5). */
  driver: DriverId;
  /** 0078: slot → the library prompt it plays. */
  prompts: Partial<Record<PromptSlot, string>>;
}

const shape = (n: typeof numbers.$inferSelect, slots: Partial<Record<PromptSlot, string>> = {}): AdminNumber => ({
  id: n.id, e164: n.e164, label: n.label, greeting: n.greeting, menuTemplate: n.menuTemplate as MenuTemplate,
  // `{}` is "no settings" (straight to queue, or open/closed without a greeting).
  menuSettings: n.menuSettings && Object.keys(n.menuSettings).length ? n.menuSettings : null, recordCalls: n.recordCalls,
  aiEnabled: n.aiEnabled, callerIntro: n.callerIntro, driver: n.driver, prompts: slots,
});

/**
 * `05` ID-5 / DR §4.4: a number belongs to one driver, and in this build that
 * is the instance's (`CAPE_VOICE_DRIVER`). The database CHECK only knows which
 * drivers exist; this is where "equals the instance driver" is enforced, on
 * every write a number gets. The app has no create path yet (numbers are
 * seeded and take the column default); one added later calls this too.
 */
export function numberDriverIssue(driver: string): Issue | null {
  return driver === driverConfig().id ? null : { path: "driver", message: "driver_not_instance_driver" };
}

export async function listNumbers(tenantId: string | null): Promise<AdminNumber[]> {
  const rows = await db.select().from(numbers).where(tenantId ? eq(numbers.tenantId, tenantId) : undefined).orderBy(numbers.e164);
  const slots = await slotsOf(db, rows.map(r => r.id));
  return rows.map(n => shape(n, slots.get(n.id)));
}

export const numberPatch = z.object({
  label: z.string().trim().min(1).max(80).optional(),
  // The offer card's greeting line (`00` §5); an empty string clears it.
  greeting: z.string().trim().max(200).nullable().optional(),
  menuTemplate: z.enum(MENU_TEMPLATES).optional(),
  menuSettings: z.record(z.unknown()).nullable().optional(),
  recordCalls: z.boolean().optional(),
  aiEnabled: z.boolean().optional(),
  callerIntro: z.boolean().optional()
    .describe("The caller intro: on, a caller hears the number's welcome and hold music while waiting; off, they hear ringing until answered."),
  // 0078: slot → prompt id, or null to go back to the number's own text. Slots left out are unchanged.
  prompts: z.record(z.enum(PROMPT_SLOTS), z.string().regex(/^prm_[A-Za-z0-9]{16}$/).nullable()).optional(),
}).strict();

export type NumberPatchResult = { status: "ok"; number: AdminNumber } | { status: "not_found" } | { status: "invalid"; issues: Issue[] };

export async function patchNumber(actor: { userId: string; req: Request }, id: string, patch: z.infer<typeof numberPatch>): Promise<NumberPatchResult> {
  return db.transaction(async tx => {
    const [current] = await tx.select().from(numbers).where(eq(numbers.id, id)).for("update");
    if (!current) return { status: "not_found" } as const;
    const driverIssue = numberDriverIssue(current.driver);
    if (driverIssue) return { status: "invalid", issues: [driverIssue] } as const;
    // 0078: a prompt is the number's tenant's or it is not found — never another tenant's words on this line.
    const wanted = Object.entries(patch.prompts ?? {}) as [PromptSlot, string | null][];
    const ids = [...new Set(wanted.map(([, promptId]) => promptId).filter((p): p is string => !!p))];
    const owned = ids.length ? await tx.select({ id: prompts.id, text: prompts.text }).from(prompts)
      .where(and(inArray(prompts.id, ids), eq(prompts.tenantId, current.tenantId))) : [];
    const missing = wanted.filter(([, promptId]) => promptId && !owned.some(o => o.id === promptId));
    if (missing.length) return { status: "invalid", issues: missing.map(([slot]) => ({ path: `prompts.${slot}`, message: "prompt_not_found" })) } as const;
    const template = patch.menuTemplate ?? current.menuTemplate as MenuTemplate;
    // A template change without new settings keeps the old ones only where they
    // still validate; `null` clears them.
    let settings = patch.menuSettings === undefined ? current.menuSettings : patch.menuSettings ?? {};
    // A menu whose prompt is a library prompt keeps that prompt's words in its settings too, so the settings stay a
    // complete menu the engine can read on its own (the library prompt wins at call time).
    if (template === "menu" && settings && typeof settings === "object" && !String((settings as { prompt?: unknown }).prompt ?? "").trim()) {
      const menuPromptId = patch.prompts?.menu !== undefined ? patch.prompts.menu
        : (await tx.select({ promptId: numberPrompts.promptId }).from(numberPrompts).where(and(eq(numberPrompts.numberId, id), eq(numberPrompts.slot, "menu"))))[0]?.promptId;
      const words = menuPromptId ? owned.find(o => o.id === menuPromptId)?.text
        ?? (await tx.select({ text: prompts.text }).from(prompts).where(eq(prompts.id, menuPromptId)))[0]?.text : undefined;
      if (words) settings = { ...settings, prompt: words };
    }
    try { validateNumberRouting(template, settings); }
    catch (error) {
      if (error instanceof z.ZodError) return { status: "invalid", issues: issuesOf(error, ["menuSettings"]) } as const;
      throw error;
    }
    const changes = {
      ...(patch.label !== undefined ? { label: patch.label } : {}),
      ...(patch.greeting !== undefined ? { greeting: patch.greeting || null } : {}),
      menuTemplate: template, menuSettings: template === "straight-to-queue" ? {} : settings,
      ...(patch.recordCalls !== undefined ? { recordCalls: patch.recordCalls } : {}),
      ...(patch.aiEnabled !== undefined ? { aiEnabled: patch.aiEnabled } : {}),
      ...(patch.callerIntro !== undefined ? { callerIntro: patch.callerIntro } : {}),
    };
    const [updated] = await tx.update(numbers).set(changes).where(eq(numbers.id, id)).returning();
    for (const [slot, promptId] of wanted) {
      if (promptId) await tx.insert(numberPrompts).values({ numberId: id, slot, promptId })
        .onConflictDoUpdate({ target: [numberPrompts.numberId, numberPrompts.slot], set: { promptId } });
      else await tx.delete(numberPrompts).where(and(eq(numberPrompts.numberId, id), eq(numberPrompts.slot, slot)));
    }
    // Review 7b C1: switching the number's AI off stops, in this transaction, its calls still waiting for AI.
    if (patch.aiEnabled === false) { await lockAiPolicy(tx, updated.tenantId); await revalidateOpenAi(tx, updated.tenantId); }
    await logAccess(tx, { userId: actor.userId, action: "admin.number.update", subject: `number:${id}`, req: actor.req,
      detail: { fields: Object.keys(patch), ...(wanted.length ? { prompts: Object.fromEntries(wanted) } : {}) } });
    return { status: "ok", number: shape(updated, (await slotsOf(tx, [id])).get(id)) } as const;
  });
}
