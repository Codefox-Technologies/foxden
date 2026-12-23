"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { isRefused } from "@/lib/access/manage";
import { requireActionUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { archiveReport, createReport, pauseReport, releaseReport, removeRecipient, resumeReport, sendBackReport, updateReport, type ReportInput } from "@/lib/results-reports/reports";
import { sendPreview } from "@/lib/results-reports/send";

function inputOf(form: FormData): ReportInput {
  const one = (k: string) => {
    const v = form.get(k);
    return typeof v === "string" ? v : undefined;
  };
  const all = (k: string) => form.getAll(k).filter((v): v is string => typeof v === "string" && v !== "");
  const to = all("to");
  return {
    name: one("name"),
    site_id: one("site") ?? "all",
    sections: all("sections"),
    fold_small: one("fold_small") === "on",
    frequency: one("frequency"),
    weekday: one("weekday"),
    hour: one("hour"),
    sender_id: one("sender") ?? "",
    share_id: one("share") ?? "",
    // The To field's values are kinds and ids: `member:usr_...`, `destination:dst_...`, or an address as
    // typed.
    members: to.filter((v) => v.startsWith("member:")).map((v) => v.slice(7)),
    destination_ids: to.filter((v) => v.startsWith("destination:")).map((v) => v.slice(12)),
    addresses: to.filter((v) => !v.startsWith("member:") && !v.startsWith("destination:")),
    add_stopped: one("add_stopped") === "on",
    // The saved reports, only when the dialog drew them.
    ...(one("riders") === "1" ? { report_ids: all("reports") } : {}),
  };
}

const refresh = (id?: string) => {
  revalidatePath("/results/reports");
  if (id) revalidatePath(`/results/reports/mails/${id}`);
};

/** A person's mail is on at once. */
export async function createReportAction(_prev: ActionState, form: FormData): Promise<ActionState & { href?: string }> {
  try {
    const done = await createReport(getDb(), await requireActionUser(), inputOf(form), "screen");
    if (isRefused(done)) return done;
    refresh();
    return { notice: `${done.name} is on.`, href: `/results/reports/mails/${done.id}` };
  } catch (err) {
    return actionError(err, "The mail could not be set up. Try again.");
  }
}

/** A person's change applies at once; a release carries what the dialog showed. */
export async function updateReportAction(id: string, fingerprint: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const done = await updateReport(getDb(), await requireActionUser(), id, { ...inputOf(form), fingerprint }, "screen");
    if (isRefused(done)) return done;
    refresh(id);
    return { notice: `${done.name} is changed.` };
  } catch (err) {
    return actionError(err, "The mail could not be changed. Try again.");
  }
}

export async function pauseReportAction(id: string): Promise<ActionState> {
  try {
    const done = await pauseReport(getDb(), await requireActionUser(), id);
    if (isRefused(done)) return done;
    refresh(id);
    return { notice: `${done.name} is paused.` };
  } catch (err) {
    return actionError(err, "The mail could not be paused. Try again.");
  }
}

/** A person's only: no tool resumes a mail. */
export async function resumeReportAction(id: string): Promise<ActionState> {
  try {
    const done = await resumeReport(getDb(), await requireActionUser(), id, "screen");
    if (isRefused(done)) return done;
    refresh(id);
    return { notice: `${done.name} is on again.` };
  } catch (err) {
    return actionError(err, "The mail could not be resumed. Try again.");
  }
}

export async function archiveReportAction(id: string): Promise<ActionState> {
  try {
    const done = await archiveReport(getDb(), await requireActionUser(), id);
    if (isRefused(done)) return done;
    refresh(id);
    return { notice: `${done.name} is archived.` };
  } catch (err) {
    return actionError(err, "The mail could not be archived. Try again.");
  }
}

export async function removeRecipientAction(reportId: string, recipientId: string): Promise<ActionState> {
  try {
    const done = await removeRecipient(getDb(), await requireActionUser(), reportId, recipientId);
    if (isRefused(done)) return done;
    refresh(reportId);
    return { notice: "Removed." };
  } catch (err) {
    return actionError(err, "That could not be removed. Try again.");
  }
}

/** To the person alone. */
export async function previewReportAction(id: string): Promise<ActionState> {
  try {
    const done = await sendPreview(getDb(), await requireActionUser(), id);
    if ("error" in done) return done;
    return done.sent ? { notice: done.said } : { error: done.said };
  } catch (err) {
    return actionError(err, "The preview could not be sent. Try again.");
  }
}

/** Release it as they read it, or send it back with a reason. */
export async function answerReportAskAction(id: string, release: boolean, fingerprint: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    const reason = form.get("reason");
    const done = release ? await releaseReport(getDb(), user, id, fingerprint) : await sendBackReport(getDb(), user, id, typeof reason === "string" ? reason : "");
    if (isRefused(done)) return done;
    refresh(id);
    return { notice: release ? `${done.name}: released.` : `${done.name}: sent back.` };
  } catch (err) {
    return actionError(err, "That could not be decided. Try again.");
  }
}
