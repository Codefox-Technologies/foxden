"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requirePageActor } from "@/lib/auth/page";
import type { Actor } from "@/lib/access/actor";
import { applyProposal, approveProposal, proposeChanges } from "@/lib/changesets/proposals";
import { isDomainError } from "@/lib/core/errors";
import { withCommandTx, withReadSnapshot } from "@/lib/db/tx";
import { isUuid } from "@/lib/ids";
import { requestResend } from "@/lib/automations/adapters/email";
import { cancelRun, rerunRun } from "@/lib/automations/engine/runs";
import { reviewProposalAutomations } from "@/lib/automations/view/review";
import { setAiExternalSend } from "@/lib/ai/settings";

/**
 * Each action re-authenticates, because a layout is not an auth boundary. Publishing is a change set, never a
 * write of its own.
 */
export interface BuilderState { error?: string; issues?: string[]; /** Refused until they confirm it's them: the form links there. */ reauth?: boolean }

const message = (e: unknown): BuilderState => {
  if (!isDomainError(e)) throw e;
  const issues = (e.details?.issues as Array<{ path: unknown[]; message: string }> | undefined) ?? [];
  return { error: e.message, issues: issues.map((i) => `${(i.path ?? []).join(".")}: ${i.message}`), ...(e.code === "reauth_required" ? { reauth: true } : {}) };
};

/**
 * Applied at once only when this person may and there is nothing to read first (a value carried to people its
 * source doesn't reach, an AI step, a pinned policy); otherwise it waits on Settings, Changes. Returns where
 * to go next.
 */
async function save(actor: Actor, op: unknown, summary?: string): Promise<string> {
  const p = await proposeChanges(actor, { summary, operations: [op] });
  const waits = `/settings/changes?notice=waiting#proposal-${p.id}`;
  if (!p.youCan.approve) return waits;
  const [r] = await withReadSnapshot((tx) => reviewProposalAutomations(tx, actor, p));
  if (!r || r.error || (r.op !== "archive_automation" && (r.flows.length || r.ai || r.pins.length))) return waits;
  const approved = await approveProposal(actor, { proposalId: p.id, version: p.version, hash: p.hash });
  if (!approved.youCan.apply) return waits;
  await applyProposal(actor, { proposalId: p.id, version: p.version });
  revalidatePath("/automations");
  return `/automations/${r.key}?notice=${r.op === "archive_automation" ? "applied" : "published"}`;
}

export async function proposeAutomationAction(_: BuilderState, form: FormData): Promise<BuilderState> {
  const actor = await requirePageActor("/automations");
  let op: unknown;
  try { op = JSON.parse(String(form.get("op") ?? "")); } catch { return { error: "That automation isn't complete." }; }
  let to: string;
  try { to = await save(actor, op, String(form.get("summary") ?? "").slice(0, 2000) || undefined); }
  catch (e) { return message(e); }
  redirect(to);
}

/**
 * A refusal travels in the URL as its error CODE, never as text, so a link can't put words on the page
 * (lib/ui/automations.ts NOTICES).
 */
const refused = (e: unknown) => { if (!isDomainError(e)) throw e; return `refused_${e.code}`; };

const said = (e: unknown): BuilderState => {
  const { error, issues: _, ...rest } = message(e);
  const code = (e as { details?: { issues?: Array<{ code?: string }> } }).details?.issues?.[0]?.code;
  return { error: code === "dependent_runs" ? "It has runs that haven't finished. Cancel them from the list of runs, or let them finish, then archive it." : error, ...rest };
};

/** At most once, through IO's resend. */
export async function resendAction(form: FormData): Promise<void> {
  const actor = await requirePageActor("/automations");
  const effectId = String(form.get("effect") ?? "");
  const runId = effectId.split(":")[0] ?? "";
  let notice = "resend";
  try { await withCommandTx((tx) => requestResend(tx, actor, effectId)); }
  catch (e) { notice = refused(e); }
  redirect(isUuid(runId) ? `/automations/runs/${runId}?notice=${notice}` : "/automations");
}

export async function rerunAction(form: FormData): Promise<BuilderState> {
  const actor = await requirePageActor("/automations");
  const runId = String(form.get("run") ?? "");
  const choice = form.get("choice") === "current" ? "current" : "original";
  let id: string;
  try { id = await withCommandTx((tx) => rerunRun(tx, actor, runId, choice)); }
  catch (e) { return said(e); }
  redirect(`/automations/runs/${id}`);
}

export async function cancelRunAction(form: FormData): Promise<void> {
  const actor = await requirePageActor("/automations");
  const runId = String(form.get("run") ?? "");
  let notice = "cancelled";
  try { await withCommandTx((tx) => cancelRun(tx, actor, runId)); }
  catch (e) { notice = refused(e); }
  redirect(`/automations/runs/${runId}?notice=${notice}`);
}

export async function proposeOpAction(form: FormData): Promise<BuilderState> {
  const actor = await requirePageActor("/automations");
  const key = String(form.get("key") ?? "");
  const what = String(form.get("what") ?? "");
  const op = what === "archive" ? { op: "archive_automation", key }
    : what === "restore" ? { op: "restore_automation", key } : null;
  if (!op) redirect("/automations");
  let to: string;
  try { to = await save(actor, op); }
  catch (e) { return said(e); }
  redirect(to);
}

/**
 * Admins only, in the app, recently signed in. Never a change set. An evaluated model must still have written
 * the text.
 */
export async function setAiExternalSendAction(form: FormData): Promise<void> {
  const actor = await requirePageActor("/automations");
  const key = String(form.get("key") ?? "");
  let notice = form.get("enabled") === "1" ? "ai_send_on" : "ai_send_off";
  try { await withCommandTx((tx) => setAiExternalSend(tx, actor, { automation: key, enabled: form.get("enabled") === "1" })); }
  catch (e) { notice = refused(e); }
  revalidatePath(`/automations/${key}`);
  redirect(`/automations/${encodeURIComponent(key)}?notice=${notice}`);
}
