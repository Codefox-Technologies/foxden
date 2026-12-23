"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { getDb } from "@/lib/db/client";
import { passStepIn, roomPath, VISIT_COOKIE } from "@/lib/outsiders/session";
import { maskAddress } from "@/lib/shares/visit";
import { gateHref } from "@/lib/rooms/gate/paths";
import { signingLink } from "@/lib/rooms/gate/steps/deal-document";
import { acceptTermsAs, answerAs, askToBeLetIn, checkDealDocumentCode, checkGateCode, PREVIEW_TAKES_NOTHING, provedAddress, requestDealDocumentCode, requestGateCode, STALE, takeable, type Taker } from "@/lib/rooms/gate/visit";
import { RoomRefusal } from "@/lib/rooms/rooms";
import { openVisit } from "@/lib/rooms/visitor";

/**
 * Each action reads the link and its visit again and refuses one that has stopped; nothing here reads a
 * member's session.
 */

const GONE = "This link no longer works.";
type CodeState = ActionState<{ sentTo?: string }>;

const visitToken = async () => (await cookies()).get(VISIT_COOKIE)?.value;

async function taker(token: string): Promise<Taker | null> {
  const v = await openVisit(getDb(), token, await visitToken());
  if (v?.preview) throw new RoomRefusal(PREVIEW_TAKES_NOTHING);
  return v ? { room: v.room, invitee: v.invitee, visit: v.visit, preview: false } : null;
}

export async function acceptTermsAction(token: string, stepId: string, then: string | null, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const who = await taker(token);
    if (!who) return { error: GONE };
    const done = await acceptTermsAs(getDb(), who, stepId, { name: String(form.get("name") ?? ""), agreed: form.get("agreed") === "on" });
    if (!done.ok) return { error: done.message };
  } catch (err) {
    return actionError(err, "Could not record your acceptance.");
  }
  redirect(gateHref(token, then));
}

export async function gateRequestCodeAction(token: string, stepId: string, _prev: CodeState, form: FormData): Promise<CodeState> {
  try {
    const who = await taker(token);
    if (!who) return { error: GONE };
    const asked = await requestGateCode(getDb(), who, stepId, form.has("email") ? String(form.get("email")) : null);
    if (!asked.ok) return { error: asked.message };
    // The address they were invited at is shown masked; one they typed is theirs to see.
    return { ok: true, sentTo: form.has("email") ? asked.email : maskAddress(asked.email), notice: "A code is on its way." };
  } catch (err) {
    return actionError(err, "Could not send a code.");
  }
}

export async function gateCheckCodeAction(token: string, stepId: string, then: string | null, _prev: CodeState, form: FormData): Promise<CodeState> {
  try {
    const db = getDb();
    const who = await taker(token);
    if (!who) return { error: GONE };
    const typed = form.has("email") ? String(form.get("email")) : null;
    const checked = await checkGateCode(db, who, stepId, typed, String(form.get("code") ?? ""));
    if (!checked.ok) return { error: checked.message, sentTo: typed ?? undefined };
    const c = await passStepIn(db, { kind: "room", roomId: who.room.id, inviteeId: who.invitee.id, organisationId: who.room.organisationId }, roomPath(token), await visitToken(), { email: checked.email });
    (await cookies()).set(c.name, c.value, c.options);
  } catch (err) {
    return actionError(err, "Could not check the code.");
  }
  redirect(gateHref(token, then));
}

export async function answerAction(token: string, stepId: string, then: string | null, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const who = await taker(token);
    if (!who) return { error: GONE };
    const values = new Map<string, string>();
    for (const [k, v] of form.entries()) if (k.startsWith("q:") && typeof v === "string") values.set(k.slice(2), v);
    const done = await answerAs(getDb(), who, stepId, values);
    if (!done.ok) return { error: done.message };
  } catch (err) {
    return actionError(err, "Could not send your answers.");
  }
  redirect(gateHref(token, then));
}

export async function askAction(token: string, stepId: string, then: string | null, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const who = await taker(token);
    if (!who) return { error: GONE };
    const done = await askToBeLetIn(getDb(), who, stepId, String(form.get("note") ?? ""));
    if (!done.ok) return { error: done.message };
  } catch (err) {
    return actionError(err, "Could not send your request.");
  }
  redirect(gateHref(token, then));
}

/**
 * Fennec is asked for the signing link only for the signatory, and they are sent straight to it. The link
 * is never kept, and never drawn on a page anyone else could open.
 */
/** The code goes to the signatory's own address, before the signing link is theirs. */
export async function dealDocumentCodeRequestAction(token: string, stepId: string, _prev: CodeState, _form: FormData): Promise<CodeState> {
  try {
    const who = await taker(token);
    if (!who) return { error: GONE };
    const asked = await requestDealDocumentCode(getDb(), who, stepId);
    if (!asked.ok) return { error: asked.message };
    return { ok: true, sentTo: maskAddress(asked.email), notice: "A code is on its way." };
  } catch (err) {
    return actionError(err, "Could not send a code.");
  }
}

export async function dealDocumentCodeCheckAction(token: string, stepId: string, then: string | null, _prev: CodeState, form: FormData): Promise<CodeState> {
  try {
    const db = getDb();
    const who = await taker(token);
    if (!who) return { error: GONE };
    const checked = await checkDealDocumentCode(db, who, stepId, String(form.get("code") ?? ""));
    if (!checked.ok) return { error: checked.message };
    const c = await passStepIn(db, { kind: "room", roomId: who.room.id, inviteeId: who.invitee.id, organisationId: who.room.organisationId }, roomPath(token), await visitToken(), { email: checked.email });
    (await cookies()).set(c.name, c.value, c.options);
  } catch (err) {
    return actionError(err, "Could not check the code.");
  }
  redirect(gateHref(token, then));
}

export async function signDealDocumentAction(token: string, stepId: string, _prev: ActionState, _form: FormData): Promise<ActionState> {
  let url: string;
  try {
    const db = getDb();
    const who = await taker(token);
    if (!who) return { error: GONE };
    const at = await takeable(db, who, stepId, "deal-document");
    if (!at) return { error: STALE };
    const link = await signingLink(who.room, at.step, who.invitee, await provedAddress(db, who));
    if (!link.ok) return { error: link.message };
    url = link.url;
  } catch (err) {
    return actionError(err, "Could not open the signing page.");
  }
  redirect(url);
}
