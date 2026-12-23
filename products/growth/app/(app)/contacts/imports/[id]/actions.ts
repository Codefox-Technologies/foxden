"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { isRefused } from "@/lib/access/manage";
import { discardImport, startImport } from "@/lib/audience/imports";
import { requireActionUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";

export type StartImportState = ActionState;

export async function startImportAction(id: string, _prev: StartImportState, form: FormData): Promise<StartImportState> {
  try {
    const mapping: Record<string, string> = {};
    for (const [key, value] of form.entries()) if (key.startsWith("map:")) mapping[key.slice(4)] = String(value);
    const done = await startImport(getDb(), await requireActionUser(), id, {
      via: "screen",
      mapping,
      topicId: ["", "none"].includes(String(form.get("topic") ?? "")) ? null : String(form.get("topic")),
      statement: String(form.get("statement") ?? ""),
      consent: form.get("consent") === "yes",
    });
    if (isRefused(done)) return done;
    revalidatePath(`/contacts/imports/${id}`);
    revalidatePath("/contacts");
    return { notice: "The import has started." };
  } catch (err) {
    return actionError(err, "The import could not be started. Try again.");
  }
}

export async function discardImportAction(id: string): Promise<{ error?: string }> {
  try {
    const done = await discardImport(getDb(), await requireActionUser(), id);
    if (isRefused(done)) return done;
    revalidatePath("/contacts");
    return {};
  } catch (err) {
    return actionError(err, "The import could not be discarded. Try again.");
  }
}
