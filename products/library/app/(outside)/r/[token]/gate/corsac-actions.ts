"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { getDb } from "@/lib/db/client";
import { askForMyDocument, checkSigningCode, nominateSignatory, requestSigningCode, signingLink } from "@/lib/integrations/corsac/visitor";
import { passStepIn, roomPath, VISIT_COOKIE } from "@/lib/outsiders/session";
import { gateHref } from "@/lib/rooms/gate/paths";
import { PREVIEW_TAKES_NOTHING, type Taker } from "@/lib/rooms/gate/visit";
import { RoomRefusal } from "@/lib/rooms/rooms";
import { openVisit } from "@/lib/rooms/visitor";
import { maskAddress } from "@/lib/shares/visit";

/**
 * A room's "sign a document in Corsac" step, as the person holding the link takes it
 * (lib/integrations/corsac/visitor.ts). Each action reads the link and its visit again and refuses one that
 * has stopped. The link to sign reaches only the signatory's verified visit, as a redirect to Corsac.
 */

const GONE = "This link no longer works.";
type CodeState = ActionState<{ sentTo?: string }>;

const visitToken = async () => (await cookies()).get(VISIT_COOKIE)?.value;

/** The person taking the step; a preview (0044) is answered with its own words and takes nothing. */
async function taker(token: string): Promise<Taker | null> {
  const v = await openVisit(getDb(), token, await visitToken());
  if (v?.preview) throw new RoomRefusal(PREVIEW_TAKES_NOTHING);
  return v ? { room: v.room, invitee: v.invitee, visit: v.visit, preview: false } : null;
}

export async function askForDocumentAction(token: string, stepId: string, then: string | null, _prev: ActionState, _form: FormData): Promise<ActionState> {
  try {
    const who = await taker(token);
    if (!who) return { error: GONE };
    const done = await askForMyDocument(getDb(), who, stepId);
    if (!done.ok) return { error: done.message };
  } catch (err) {
    return actionError(err, "Could not ask for your document.");
  }
  redirect(gateHref(token, then));
}

export async function signingCodeRequestAction(token: string, stepId: string, _prev: CodeState, _form: FormData): Promise<CodeState> {
  try {
    const who = await taker(token);
    if (!who) return { error: GONE };
    const asked = await requestSigningCode(getDb(), who, stepId);
    if (!asked.ok) return { error: asked.message };
    return { ok: true, sentTo: maskAddress(asked.email), notice: "A code is on its way." };
  } catch (err) {
    return actionError(err, "Could not send a code.");
  }
}

export async function signingCodeCheckAction(token: string, stepId: string, then: string | null, _prev: CodeState, form: FormData): Promise<CodeState> {
  try {
    const db = getDb();
    const who = await taker(token);
    if (!who) return { error: GONE };
    const checked = await checkSigningCode(db, who, stepId, String(form.get("code") ?? ""));
    if (!checked.ok) return { error: checked.message };
    const c = await passStepIn(db, { kind: "room", roomId: who.room.id, inviteeId: who.invitee.id, organisationId: who.room.organisationId }, roomPath(token), await visitToken(), { email: checked.email });
    (await cookies()).set(c.name, c.value, c.options);
  } catch (err) {
    return actionError(err, "Could not check the code.");
  }
  redirect(gateHref(token, then));
}

/** Hands the signatory's verified visit to Corsac's signing page; anyone else is told why not. */
export async function openSigningAction(token: string, stepId: string, _prev: ActionState, _form: FormData): Promise<ActionState> {
  let url: string;
  try {
    const who = await taker(token);
    if (!who) return { error: GONE };
    const link = await signingLink(getDb(), who, stepId);
    if (!link.ok) return { error: link.message };
    url = link.url;
  } catch (err) {
    return actionError(err, "Could not open the document.");
  }
  redirect(url);
}

export async function nominateAction(token: string, stepId: string, then: string | null, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const who = await taker(token);
    if (!who) return { error: GONE };
    const done = await nominateSignatory(getDb(), who, stepId, { name: String(form.get("name") ?? ""), email: String(form.get("email") ?? "") });
    if (!done.ok) return { error: done.message };
  } catch (err) {
    return actionError(err, "Could not name the person who signs.");
  }
  redirect(gateHref(token, then));
}
