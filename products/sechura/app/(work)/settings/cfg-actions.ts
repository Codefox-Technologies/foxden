"use server";

import { revalidatePath } from "next/cache";
import { requirePageActor } from "@/lib/auth/page";
import { keyFor, saveOps } from "./save";
import { isDomainError } from "@/lib/core/errors";
import { FormProblem, opsFromForm } from "@/lib/ui/cfg-forms";
import { toUiError } from "@/lib/ui/run";

export interface ConfigFormState {
  error?: string; notice?: string; applied?: boolean;
  /** The form links to the confirmation in a tab of its own, so what was typed stays. */
  reauth?: boolean;
  /** Paths as the change set's validation anchors them (`["definition", "steps", 0, …]`). */
  issues?: Array<{ path: Array<string | number>; message: string }>;
}

export async function configChangeAction(_: ConfigFormState, form: FormData): Promise<ConfigFormState> {
  const actor = await requirePageActor("/settings/changes");
  try {
    const operations = opsFromForm(form) as Array<{ op: string; key: string; name: string }>;
    for (const o of operations) {
      const kind = /^create_(calendar|sla_policy|role_bundle)$/.exec(o.op)?.[1] as "calendar" | "sla_policy" | "role_bundle" | undefined;
      if (kind) o.key = await keyFor(actor, kind, o.key, o.name);
    }
    const summary = String(form.get("summary") ?? "").slice(0, 2000) || undefined;
    const state = await saveOps(actor, operations, summary);
    revalidatePath("/settings", "layout");
    return state;
  } catch (e) {
    if (e instanceof FormProblem) return { error: e.message };
    if (!isDomainError(e)) throw e;
    const issues = (e.details?.issues as Array<{ path: unknown[]; message: string }> | undefined) ?? [];
    return {
      error: [e.message, ...issues.slice(1).map((i) => i.message)].join("\n"),
      ...(e.code === "reauth_required" ? { reauth: true } : {}),
      ...(issues.length ? { issues: issues.map((i) => ({ path: (Array.isArray(i.path) ? i.path : []).filter((x): x is string | number => typeof x === "string" || typeof x === "number"), message: i.message })) } : {}),
    };
  }
}

/**
 * Null when applied, false when it waits for someone's approval, else the refusal's words. `kind` comes from
 * the browser, so only these two are let through.
 */
export async function renameInPlaceAction(kind: string, key: string, name: string): Promise<string | null | false> {
  if (kind !== "client_account" && kind !== "role_bundle") return "That can't be renamed here.";
  const actor = await requirePageActor("/settings/changes");
  try {
    const saved = await saveOps(actor, [{ op: `update_${kind}`, key, set: { name: String(name).trim() } }]);
    revalidatePath("/settings", "layout");
    return saved.applied ? null : false;
  } catch (e) {
    if (!isDomainError(e)) throw e;
    if (e.code === "reauth_required") return "Confirm it's you first (sign in again), then rename it.";
    const issues = (e.details?.issues as Array<{ message: string }> | undefined) ?? [];
    return issues[0]?.message ?? toUiError(e).error ?? e.message;
  }
}
