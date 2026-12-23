"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { getDb } from "@/lib/db/client";
import { DOOR_PATH } from "@/lib/door/people";
import { askDoorCode, DOOR_COOKIE, enterDoor, leaveDoor } from "@/lib/door/session";
import { normaliseAddress } from "@/lib/outsiders/verify";

type CodeState = ActionState<{ sentTo?: string }>;

/** Every answer takes this long at least, so how long one took does not say whether an address is known. */
const SAME_TIME_MS = 700;
async function evenly<T>(work: Promise<T>): Promise<T> {
  const [done] = await Promise.all([work, new Promise((resolve) => setTimeout(resolve, SAME_TIME_MS))]);
  return done;
}

export async function doorAskAction(_prev: CodeState, form: FormData): Promise<CodeState> {
  const address = normaliseAddress(String(form.get("email") ?? ""));
  if (!address) return { error: "Enter your email address." };
  // A failure is answered as everything else is: only somebody let in could have met one.
  await evenly(askDoorCode(getDb(), address).catch((err: unknown) => void actionError(err, "Could not send a code.")));
  return { ok: true, sentTo: address };
}

export async function doorEnterAction(_prev: CodeState, form: FormData): Promise<CodeState> {
  const address = String(form.get("email") ?? "");
  try {
    const cookie = await evenly(enterDoor(getDb(), address, String(form.get("code") ?? "")));
    if (!cookie) return { error: "That code is not right, or it has stopped working. Check it, or ask for another.", sentTo: address };
    (await cookies()).set(cookie.name, cookie.value, cookie.options);
    return { ok: true };
  } catch (err) {
    return actionError(err, "Could not check the code.");
  }
}

export async function doorLeaveAction(): Promise<void> {
  const jar = await cookies();
  const gone = await leaveDoor(getDb(), jar.get(DOOR_COOKIE)?.value);
  jar.set(gone.name, gone.value, gone.options);
  redirect(DOOR_PATH);
}
