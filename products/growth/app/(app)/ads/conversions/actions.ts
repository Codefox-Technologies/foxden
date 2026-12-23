"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { isRefused } from "@/lib/access/manage";
import { requireActionUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { createConversion, pauseConversion, releaseConversionAsk, resumeConversion, sendBackConversionAsk, sendPastConversions, startConversion, updateConversion, type ConversionInput } from "@/lib/paid/conversions";
import { sendAgain } from "@/lib/paid/send";
import { makeLinkedInRule } from "@/lib/paid/targets";

export interface ConversionDraftInput {
  name: string;
  source: "signup" | "deal_won";
  forms: string[];
  valueRule: "none" | "fixed" | "deal";
  fixedValue: string;
  currency: string;
  destinations: Array<{ accountId: string; targetId: string; targetName: string; eventName: string }>;
}

const inputOf = (d: ConversionDraftInput): ConversionInput => ({ name: d.name, source: d.source, forms: d.forms, valueRule: d.valueRule, fixedValue: d.fixedValue, currency: d.currency, destinations: d.destinations });

const refresh = (id: string) => {
  revalidatePath("/ads");
  revalidatePath(`/ads/conversions/${id}`);
  revalidatePath("/");
};

export async function createConversionAction(d: ConversionDraftInput): Promise<ActionState> {
  let id: string;
  try {
    const done = await createConversion(getDb(), await requireActionUser(), inputOf(d));
    if (isRefused(done)) return done;
    id = done.id;
  } catch (err) {
    return actionError(err, "The conversion could not be saved. Try again.");
  }
  revalidatePath("/ads");
  redirect(`/ads/conversions/${id}`);
}

export async function updateConversionAction(id: string, d: ConversionDraftInput): Promise<ActionState> {
  try {
    const done = await updateConversion(getDb(), await requireActionUser(), id, inputOf(d));
    if (isRefused(done)) return done;
    refresh(id);
    return { ok: true, notice: "Saved." };
  } catch (err) {
    return actionError(err, "The conversion could not be saved. Try again.");
  }
}

export async function startConversionAction(id: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const done = await startConversion(getDb(), await requireActionUser(), id, { fingerprint: form.get("fingerprint"), note: form.get("note") }, "screen");
    if (isRefused(done)) return done;
    refresh(id);
    return { ok: true, notice: done.sentence };
  } catch (err) {
    return actionError(err, "It could not be started. Try again.");
  }
}

/** A person's, carrying the fingerprint the page showed. No tool releases an ask. */
export async function releaseConversionAction(id: string, fingerprint: string): Promise<ActionState> {
  try {
    const done = await releaseConversionAsk(getDb(), await requireActionUser(), id, fingerprint);
    if (isRefused(done)) return done;
    refresh(id);
    return { ok: true, notice: "Released. It sends now." };
  } catch (err) {
    return actionError(err, "It could not be released. Try again.");
  }
}

export async function sendBackConversionAction(id: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const done = await sendBackConversionAsk(getDb(), await requireActionUser(), id, form.get("reason"));
    if (isRefused(done)) return done;
    refresh(id);
    return { ok: true, notice: "Sent back, with your reason." };
  } catch (err) {
    return actionError(err, "It could not be sent back. Try again.");
  }
}

/** Never held. */
export async function pauseConversionAction(id: string): Promise<ActionState> {
  try {
    const done = await pauseConversion(getDb(), await requireActionUser(), id);
    if (isRefused(done)) return done;
    refresh(id);
    return { ok: true, notice: "Paused: nothing more is sent." };
  } catch (err) {
    return actionError(err, "It could not be paused. Try again.");
  }
}

export async function resumeConversionAction(id: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const done = await resumeConversion(getDb(), await requireActionUser(), id, { note: form.get("note") }, "screen");
    if (isRefused(done)) return done;
    refresh(id);
    return { ok: true, notice: done.sentence };
  } catch (err) {
    return actionError(err, "It could not be resumed. Try again.");
  }
}

export async function sendPastConversionsAction(id: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const done = await sendPastConversions(getDb(), await requireActionUser(), id, { note: form.get("note"), count: form.get("count"), digest: form.get("digest") }, "screen");
    if (isRefused(done)) return done;
    refresh(id);
    return { ok: true, notice: done.sentence };
  } catch (err) {
    return actionError(err, "The past events could not be sent. Try again.");
  }
}

export async function sendAgainAction(id: string, eventId: string, accountId: string): Promise<ActionState> {
  try {
    const done = await sendAgain(getDb(), await requireActionUser(), eventId, accountId);
    if (isRefused(done)) return done;
    refresh(id);
    return { ok: true, notice: "Sending it again." };
  } catch (err) {
    return actionError(err, "It could not be sent again. Try again.");
  }
}

export async function makeLinkedInRuleAction(accountId: string, name: string, type: string): Promise<ActionState & { target?: { id: string; name: string } }> {
  try {
    const done = await makeLinkedInRule(getDb(), await requireActionUser(), accountId, { name, type });
    if (isRefused(done)) return done;
    return { ok: true, notice: "Made the rule in LinkedIn.", target: { id: done.id, name: done.name } };
  } catch (err) {
    return actionError(err, "The rule could not be made. Try again.");
  }
}
