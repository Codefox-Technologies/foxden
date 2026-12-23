"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { Actor } from "@/lib/access/actor";
import { requirePageActor } from "@/lib/auth/page";
import { isDomainError } from "@/lib/core/errors";
import { applyProposal, approveProposal, proposeChanges, rebaseProposal, sendProposal, withdrawProposal } from "@/lib/changesets/proposals";
import { proposeUndo } from "@/lib/ui/configure";

/** Each one re-authenticates (a layout is not an auth boundary). */
export interface ConfigActionState { error?: string; notice?: string; /** The refusal is "confirm it's you first": the form links there. */ reauth?: boolean }

function refusal(e: unknown): ConfigActionState {
  if (!isDomainError(e)) throw e;
  const issues = (e.details?.issues as Array<{ path: unknown[]; message: string }> | undefined) ?? [];
  return { error: [e.message, ...issues.slice(1).map((i) => `${JSON.stringify(i.path)}: ${i.message}`)].join("\n"), ...(e.code === "reauth_required" ? { reauth: true } : {}) };
}

async function act(fn: () => Promise<string>): Promise<ConfigActionState> {
  try {
    const notice = await fn();
    revalidatePath("/settings", "layout");
    return { notice };
  } catch (e) { return refusal(e); }
}

/**
 * What happened comes back as `?notice=`, a code (lib/ui/automations.ts NOTICES), never text; a refusal stays
 * on the button's form, which says why.
 */
async function onChanges(form: FormData, fn: (actor: Actor, id: string) => Promise<string>): Promise<ConfigActionState> {
  const actor = await requirePageActor("/settings/changes");
  const id = String(form.get("id") ?? "");
  let notice: string;
  try { notice = await fn(actor, id); }
  catch (e) { return refusal(e); }
  revalidatePath("/", "layout");
  redirect(`/settings/changes?notice=${notice}${notice === "applied" || !id ? "" : `#proposal-${id}`}`);
}

export async function approveAction(form: FormData): Promise<ConfigActionState> {
  return onChanges(form, async (actor, id) => {
    const version = Number(form.get("version"));
    const p = await approveProposal(actor, { proposalId: id, version, hash: String(form.get("hash")) });
    if (!p.youCan.apply || p.review.requiresMaintenanceWindow) return "approved";
    // The approval stands when applying is refused: the page says so, with why under the change (its `lastError`).
    try { await applyProposal(actor, { proposalId: id, version }); } catch (e) { if (!isDomainError(e)) throw e; return "approved"; }
    return "applied";
  });
}

/** Its approvals start again. */
export async function rebaseAction(form: FormData): Promise<ConfigActionState> {
  return onChanges(form, async (actor, id) => { await rebaseProposal(actor, { proposalId: id }); return "rebased"; });
}

export async function applyAction(form: FormData): Promise<ConfigActionState> {
  return onChanges(form, async (actor, id) => {
    await applyProposal(actor, { proposalId: id, version: Number(form.get("version")) }, { maintenanceWindow: form.get("window") === "on" ? { acknowledgedBlockingMs: Number(form.get("windowMs")) } : undefined });
    return "applied";
  });
}

/** Its proposer takes it back, or someone who could approve it turns it down. */
export async function withdrawAction(form: FormData): Promise<ConfigActionState> {
  return onChanges(form, async (actor, id) => { await withdrawProposal(actor, { proposalId: id }); return "withdrawn"; });
}

export async function sendDraftAction(form: FormData): Promise<ConfigActionState> {
  return onChanges(form, async (actor, id) => { await sendProposal(actor, { proposalId: id }); return "sent"; });
}

export async function rollbackAction(form: FormData): Promise<ConfigActionState> {
  return onChanges(form, async (actor) => { await proposeUndo(actor, { revision: Number(form.get("revision")) }); return "undo"; });
}

/**
 * Applied at once for someone who may approve it; proposed for anyone else. A type conversion is always
 * proposed, so its impact report is read before it runs. `then` must be a same-site path.
 */
export interface BuilderState extends ConfigActionState { applied?: boolean }

export async function saveChangeSetAction(_: BuilderState, form: FormData): Promise<BuilderState> {
  const actor = await requirePageActor("/settings/changes");
  let operations: unknown;
  try { operations = JSON.parse(String(form.get("ops") ?? "")); } catch { return { error: "That change isn't complete." }; }
  if (!Array.isArray(operations) || !operations.length) return { error: "Nothing to change." };
  const summary = String(form.get("summary") ?? "").slice(0, 2000) || undefined;
  const review = operations.some((o) => (o as { op?: unknown })?.op === "convert_field");
  let applied = false;
  const state = await act(async () => {
    const p = await proposeChanges(actor, { summary, operations });
    // The change-set path decides who may apply at once, not a role check here.
    if (!review && p.youCan.approve) {
      const approved = await approveProposal(actor, { proposalId: p.id, version: p.version, hash: p.hash });
      if (approved.youCan.apply) {
        const r = await applyProposal(actor, { proposalId: p.id, version: p.version });
        applied = true;
        return `Saved (revision ${r.revision}).`;
      }
    }
    return review
      ? "Proposed: review what the conversion does to existing values, then apply it, in Settings, Changes."
      : `Proposed (${p.risk.replace("_", " ")}): it takes effect once it's approved in Settings, Changes.`;
  });
  const then = String(form.get("then") ?? "");
  if (applied && then.startsWith("/") && !then.startsWith("//")) redirect(then);
  revalidatePath("/", "layout");
  return { ...state, applied };
}
