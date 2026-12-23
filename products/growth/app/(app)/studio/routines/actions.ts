"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { isRefused } from "@/lib/access/manage";
import { requireActionUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { findMaterial } from "@/lib/studio/material/client";
import { screenPresence } from "@/lib/studio/material/screen-presence";
import { createRoutine, removeRoutine, runRoutineNow, updateRoutine, type RoutineInput } from "@/lib/studio/routines";

export type RoutineState = ActionState & { href?: string };

/** The routine form's fields as the rule reads them. */
function inputOf(form: FormData): RoutineInput {
  const kind = String(form.get("kind") ?? "");
  const when =
    kind === "monthly"
      ? { kind, day: Number(form.get("day")), time: String(form.get("time") ?? "") }
      : kind === "weekly"
        ? { kind, weekday: Number(form.get("weekday")), time: String(form.get("time") ?? "") }
        : { kind, title_has: String(form.get("title_has") ?? ""), daily_cap: String(form.get("daily_cap") ?? "") };
  const start = String(form.get("start") ?? "");
  const shown = new Set(String(form.get("sources_shown") ?? "").split(",").filter(Boolean));
  const [startKind, startId] = start.split(":");
  return {
    name: String(form.get("name") ?? ""),
    brief: String(form.get("brief") ?? ""),
    when,
    timeZone: String(form.get("time_zone") ?? ""),
    // Only the sources the form drew: one it did not draw (switched off, not connected) keeps its stored value; a form
    // that drew none (material off on this server) sends no material at all, which such a server refuses.
    ...(shown.size
      ? {
          material: {
            ...(shown.has("calls") ? { calls: form.getAll("calls").at(-1) === "on" } : {}),
            ...(shown.has("meetings") ? { meetings: form.getAll("meetings").at(-1) === "on" } : {}),
            ...(shown.has("pages") ? { page_ids: form.getAll("page_ids").map(String) } : {}),
          },
        }
      : {}),
    startFrom: startKind === "template" && startId ? { template_id: startId } : startKind === "topic" && startId ? { last_campaign_on_topic: startId } : null,
    // What it makes and where (studio-2): only when the form drew the choice.
    ...(form.has("makes") ? placeOf(form) : {}),
  };
}

function placeOf(form: FormData): Pick<RoutineInput, "makes" | "place" | "startFrom"> {
  const makes = String(form.get("makes"));
  if (makes === "post") return { makes, startFrom: null, place: form.get("post_to") === "series" ? { series_id: String(form.get("series_id") ?? "") } : { account_ids: form.getAll("account_ids").map(String) } };
  if (makes === "page") return { makes, startFrom: null, place: { form_id: form.get("form_id") ? String(form.get("form_id")) : null } };
  return { makes };
}

/** New routine's Save: `create_studio_routine`. Opens the routine. */
export async function createRoutineAction(_prev: RoutineState, form: FormData): Promise<RoutineState> {
  try {
    const done = await createRoutine(getDb(), await requireActionUser(), inputOf(form));
    if (isRefused(done)) return done;
    revalidatePath("/studio");
    return { ok: true, href: `/studio?routine=${done.id}` };
  } catch (err) {
    return actionError(err, "The routine could not be saved. Try again.");
  }
}

/** A routine's Save: `update_studio_routine`. */
export async function updateRoutineAction(id: string, _prev: RoutineState, form: FormData): Promise<RoutineState> {
  try {
    const done = await updateRoutine(getDb(), await requireActionUser(), id, inputOf(form));
    if (isRefused(done)) return done;
    revalidatePath("/studio");
    return { ok: true, notice: "Saved." };
  } catch (err) {
    return actionError(err, "The routine could not be saved. Try again.");
  }
}

/** A routine's switch: `update_studio_routine` with `on`. */
export async function switchRoutineAction(id: string, on: boolean): Promise<RoutineState> {
  try {
    const done = await updateRoutine(getDb(), await requireActionUser(), id, { on });
    if (isRefused(done)) return done;
    revalidatePath("/studio");
    return { ok: true, notice: on ? "Switched on." : "Switched off: it makes no draft until it is on again." };
  } catch (err) {
    return actionError(err, "The routine could not be switched. Try again.");
  }
}

/** Run now: `run_studio_routine`. */
export async function runRoutineAction(id: string): Promise<RoutineState> {
  try {
    const done = await runRoutineNow(getDb(), await requireActionUser(), id);
    if (isRefused(done)) return done;
    revalidatePath("/studio");
    return { ok: true, notice: "It runs within a minute or two; its draft appears in Your drafts." };
  } catch (err) {
    return actionError(err, "The routine could not be run. Try again.");
  }
}

/** Remove: `remove_studio_routine`. */
export async function removeRoutineAction(id: string): Promise<RoutineState> {
  try {
    const done = await removeRoutine(getDb(), await requireActionUser(), id);
    if (isRefused(done)) return done;
    revalidatePath("/studio");
    return { ok: true, href: "/studio" };
  } catch (err) {
    return actionError(err, "The routine could not be removed. Try again.");
  }
}

/** The page picker's search: Library pages the person may read, by title (`list_studio_material` kind page). */
export async function searchPagesAction(q: string): Promise<Array<{ value: string; label: string; detail?: string }>> {
  const user = await requireActionUser();
  const found = await findMaterial(user, { kinds: ["page"], q: q.trim() || undefined, since: q.trim() ? undefined : new Date(Date.now() - 365 * 86_400_000) }, { presence: await screenPresence() });
  return found.items.map((m) => ({ value: m.id, label: m.title, ...(m.detail ? { detail: m.detail } : {}) }));
}
