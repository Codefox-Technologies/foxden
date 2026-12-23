"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { requireActionUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { connectPampasForm } from "@/lib/forms/pampas";

export async function connectPampasFormAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  let id: string;
  try {
    const name = String(form.get("name") ?? "").trim();
    if (!name) return { error: "Give it a name first." };
    const done = await connectPampasForm(getDb(), await requireActionUser(), { name }, "screen");
    if ("error" in done) return done;
    id = done.id;
  } catch (err) {
    return actionError(err, "The form could not be connected. Try again.");
  }
  revalidatePath("/forms");
  redirect(`/forms/${id}`);
}
