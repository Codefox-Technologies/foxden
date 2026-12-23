"use server";

import { revalidatePath } from "next/cache";
import { portalDecide, portalFollow, portalMarkRead, portalRequest } from "@/lib/portal/actions";
import { currentPortalActorFromRequest } from "@/lib/portal/auth/current";
import { portalRequestForm } from "@/lib/portal/views";
import { logError } from "@/lib/ops/log";
import { RequestValueError, toRequestValues } from "../_ui/request-values";

/**
 * Each action reads the client from the portal session cookie, never from the form. Comments and uploads are
 * route handlers, because a server action body stops at 1 MB.
 */

export type PortalActionState = { ok?: boolean; error?: string; notice?: string; recordId?: string; visible?: boolean };

const SIGNED_OUT = "Your session has ended. Sign in again to carry on.";

/**
 * A DomainError's message is written for a person and reaches the form; anything else is logged and said
 * plainly.
 */
function refusal(e: unknown): PortalActionState {
  if (e instanceof RequestValueError) return { error: e.message };
  const err = e as { code?: unknown; message?: unknown; name?: unknown };
  if (err?.name === "DomainError" && typeof err.message === "string") return { error: err.message };
  logError("[portal] action failed", e);
  return { error: "That didn't go through. Please try again in a moment." };
}

export async function decideAction(_prev: PortalActionState, form: FormData): Promise<PortalActionState> {
  const actor = await currentPortalActorFromRequest();
  if (!actor) return { error: SIGNED_OUT };
  const decision = form.get("decision") === "reject" ? "reject" : form.get("decision") === "approve" ? "approve" : null;
  if (!decision) return { error: "Choose approve or reject." };
  try {
    const r = await portalDecide(actor, {
      approvalId: String(form.get("approvalId") ?? ""), generation: Number(form.get("generation")),
      decision, comment: typeof form.get("comment") === "string" ? String(form.get("comment")) : undefined,
    });
    if (r.status === "stale") {
      revalidatePath("/portal", "layout");
      return { error: "This changed since you opened it. Take another look, then decide." };
    }
    revalidatePath("/portal", "layout");
    return { ok: true, notice: decision === "approve" ? "Approved. Thank you." : "Sent back with your note." };
  } catch (e) {
    return refusal(e);
  }
}

export async function followAction(_prev: PortalActionState, form: FormData): Promise<PortalActionState> {
  const actor = await currentPortalActorFromRequest();
  if (!actor) return { error: SIGNED_OUT };
  const recordId = String(form.get("recordId") ?? "");
  const follow = form.get("follow") === "1";
  try {
    await portalFollow(actor, { recordId, follow });
    revalidatePath(`/portal/r/${recordId}`);
    return { ok: true, notice: follow ? "Following: we'll tell you about new messages and status changes." : "No longer following." };
  } catch (e) {
    return refusal(e);
  }
}

export async function markReadAction(_prev: PortalActionState, form: FormData): Promise<PortalActionState> {
  const actor = await currentPortalActorFromRequest();
  if (!actor) return { error: SIGNED_OUT };
  const recordId = form.get("recordId");
  try {
    const one = typeof recordId === "string" && recordId ? recordId : null;
    await portalMarkRead(actor, one ? { recordId: one } : {});
    // Opening a record: its page keeps showing what was new this time (every page is read afresh on the next
    // navigation, so the count follows).
    if (!one) revalidatePath("/portal", "layout");
    return { ok: true };
  } catch (e) {
    return refusal(e);
  }
}

export async function requestAction(_prev: PortalActionState, form: FormData): Promise<PortalActionState> {
  const actor = await currentPortalActorFromRequest();
  if (!actor) return { error: SIGNED_OUT };
  const boardId = String(form.get("boardId") ?? "");
  try {
    const shape = await portalRequestForm(actor, boardId);
    if (!shape) return { error: "This form isn't taking requests." };
    const values = toRequestValues(shape.fields, form);
    // The old page can flag a dropped answer, never grant access to a field.
    // For pages predating this marker, ignore inputs outside the client's board.
    const asked = form.getAll("asked");
    const offered = new Set(asked.length ? asked : shape.board.fields.map((f) => f.id));
    const answered = Array.from(form.entries()).flatMap(([name, value]) => {
      if (!name.startsWith("f_") || value === "") return [];
      const id = name.slice(2).replace(/_(start|end)$/, "");
      return offered.has(id) ? [id] : [];
    });
    const out = await portalRequest(actor, { boardId, answered, title: String(form.get("title") ?? ""), values });
    revalidatePath("/portal", "layout");
    return { ok: true, recordId: out.recordId, visible: out.visible, notice: shape.form.thanks || "Thanks, we have it." };
  } catch (e) {
    return refusal(e);
  }
}
