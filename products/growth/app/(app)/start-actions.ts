"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { requireActionUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { checkConnections } from "@/lib/home/checks";
import { chooseTracks } from "@/lib/home/choices";

export async function chooseTracksAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const result = await chooseTracks(getDb(), await requireActionUser(), form.getAll("tracks"));
    if ("error" in result) return result;
    revalidatePath("/");
  } catch (err) {
    return actionError(err, "Your choices could not be saved. Try again.");
  }
  redirect("/");
}

export async function checkConnectionsAction(target: string, _prev: ActionState, _form: FormData): Promise<ActionState> {
  try {
    const result = await checkConnections(getDb(), await requireActionUser(), target);
    if (!("cached" in result)) revalidatePath("/");
    return result;
  } catch (err) {
    return actionError(err, "The checks could not finish. Try again.");
  }
}
