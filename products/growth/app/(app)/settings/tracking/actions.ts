"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { isRefused } from "@/lib/access/manage";
import { requireActionUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { answerRulesAsk, setTrackingRules, type RulesInput } from "@/lib/revenue/rules";
import { answerTrackedSiteAsk, archiveTrackedSite, updateTrackedSite } from "@/lib/revenue/sites";
import { MODE_WORDS } from "@/lib/revenue/words";

/** A screen's change is a person's, so it is never held; deciding a tool's ask is a manager's. */

const refresh = (id?: string) => {
  revalidatePath("/settings/tracking");
  if (id) revalidatePath(`/settings/tracking/${id}`);
  revalidatePath("/", "layout");
};

const hostsOf = (form: FormData) => form.getAll("hosts").flatMap((v) => String(v).split(/[\s,]+/)).filter(Boolean);

export async function updateTrackedSiteAction(id: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const input: Record<string, unknown> = {};
    if (form.has("name")) input.name = form.get("name");
    if (form.has("hosts")) input.hosts = hostsOf(form);
    if (form.has("cookie_domain")) input.cookieDomain = form.get("cookie_domain");
    if (form.has("mode")) input.mode = form.get("mode");
    const done = await updateTrackedSite(getDb(), await requireActionUser(), id, input, "screen");
    if (isRefused(done)) return done;
    refresh(id);
    return { notice: `${done.name} saved.` };
  } catch (err) {
    return actionError(err, "The site could not be saved. Try again.");
  }
}

export async function saveSiteFlagAction(id: string, input: Record<string, unknown>): Promise<ActionState> {
  try {
    const done = await updateTrackedSite(getDb(), await requireActionUser(), id, input, "screen");
    if (isRefused(done)) return done;
    refresh(id);
    return { notice: "Saved." };
  } catch (err) {
    return actionError(err, "The site could not be saved. Try again.");
  }
}

export async function turnOffTrackedSiteAction(id: string): Promise<{ error?: string }> {
  try {
    const done = await updateTrackedSite(getDb(), await requireActionUser(), id, { mode: "off" }, "screen");
    if (isRefused(done)) return done;
    refresh(id);
    return {};
  } catch (err) {
    return actionError(err, "The site could not be turned off. Try again.");
  }
}

export async function archiveTrackedSiteAction(id: string): Promise<{ error?: string }> {
  try {
    const done = await archiveTrackedSite(getDb(), await requireActionUser(), id);
    if (isRefused(done)) return done;
    refresh(id);
    return {};
  } catch (err) {
    return actionError(err, "The site could not be archived. Try again.");
  }
}

/** Release is bound to what they read. */
export async function answerTrackedSiteAskAction(id: string, release: boolean, fingerprint: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const done = await answerTrackedSiteAsk(getDb(), await requireActionUser(), id, release ? { release: true, fingerprint } : { sendBack: form.get("reason") });
    if (isRefused(done)) return done;
    refresh(id);
    return { notice: release ? `${done.name}: released.` : `${done.name}: sent back.` };
  } catch (err) {
    return actionError(err, "That could not be decided. Try again.");
  }
}

export async function answerRulesAskAction(release: boolean, fingerprint: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const done = await answerRulesAsk(getDb(), await requireActionUser(), release ? { release: true, fingerprint } : { sendBack: form.get("reason") });
    if (isRefused(done)) return done;
    refresh();
    return { notice: release ? "The rules are changed." : "Sent back." };
  } catch (err) {
    return actionError(err, "That could not be decided. Try again.");
  }
}

export async function saveRulesInputAction(input: RulesInput): Promise<ActionState> {
  try {
    const done = await setTrackingRules(getDb(), await requireActionUser(), input, "screen");
    if (isRefused(done)) return done;
    refresh();
    return { notice: done.applied.length ? "Saved." : "Nothing changed." };
  } catch (err) {
    return actionError(err, "The rules could not be saved. Try again.");
  }
}
