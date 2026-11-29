"use server";

import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { db } from "@/db/client";
import { tasks } from "@/db/schema";
import { requireUser } from "@/lib/session";
import { businessIsoString, businessWallClock } from "@/common/business-days";
import { calendarFields, isCalendarList, type CalendarList } from "@/modules/calendar/service";
import { isDay } from "@/modules/calendar/days";
import { updateTask } from "@/modules/tasks/service";
import { updateDealAction } from "./deals/actions";
import { setCustomFieldValueAction } from "./custom-field-actions";

const ENTITY = { leads: "lead", contacts: "contact", companies: "company", deals: "deal" } as const;

/**
 * A card dropped on another day of a list's calendar (Corwin): the date
 * set through the very save its record page uses, so the checks, the refusal
 * and the history row are the page's. A task keeps its time of day; only its
 * day moves. Only a date the calendar offers as editable moves at all.
 */
export async function moveCalendarCardAction(list: CalendarList, recordId: string, field: string, day: string): Promise<{ error?: string }> {
  const user = await requireUser();
  if (!isCalendarList(list) || !isDay(day)) return { error: "A card can't be moved there." };
  const target = (await calendarFields(db, list)).find((f) => f.key === field);
  if (!target?.editable) return { error: "That date is set by what happened, so it can't be moved here." };

  if (list === "tasks") {
    const [task] = await db.select({ dueAt: tasks.dueAt }).from(tasks).where(eq(tasks.id, recordId)).limit(1);
    if (!task?.dueAt) return { error: "Task not found." };
    // The time of day it was due, on the business clock, on the new day.
    const time = businessIsoString(task.dueAt).slice(11, 16);
    const result = await db.transaction((tx) => updateTask(tx, recordId, { dueAt: businessWallClock(day, time) }, user.id));
    if (!result.ok) return { error: result.error };
    revalidatePath("/tasks");
    revalidatePath(`/tasks/${recordId}`);
    revalidatePath("/");
    return {};
  }
  if (list === "deals" && field === "expectedClose") {
    const form = new FormData();
    form.set("expectedClose", day);
    return updateDealAction(recordId, {}, form);
  }
  return setCustomFieldValueAction(ENTITY[list], recordId, field, day);
}
