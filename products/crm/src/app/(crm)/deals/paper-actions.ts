"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/db/client";
import { requireUser } from "@/lib/session";
import { actionError, type ActionState } from "@codefox/shared/http/action";
import { type CorsacPaperKind, QUOTE_KIND } from "@/db/schema";
import { preparePaperNow, redrawPaperSubject } from "@/modules/paper/service";
import { paperSigningLink, sendPaper } from "@/modules/paper/send";

export type PaperActionState = ActionState<{
  /** The counterparty's signing link, handed to the browser to copy, never stored. */
  url?: string;
}>;

/**
 * Bound arguments arrive from the browser: check the kind's shape. Whether the deal's pipeline sends it is
 * the paper service's to say.
 */
function paperKind(kind: string): CorsacPaperKind | null {
  return /^[a-z0-9][a-z0-9_]{0,39}$/.test(kind) && kind !== QUOTE_KIND ? kind : null;
}

export async function preparePaperAction(
  dealId: string,
  kind: string,
  _prev: PaperActionState,
  _formData: FormData,
): Promise<PaperActionState> {
  const user = await requireUser();
  const k = paperKind(kind);
  if (!k) return { error: "That kind of agreement cannot be prepared here." };
  try {
    const result = await db.transaction((tx) => preparePaperNow(tx, { dealId, kind: k, actorUserId: user.id }));
    if (!result.ok) return { error: result.error };
  } catch (err) {
    return actionError(err, "Could not prepare that agreement.");
  }
  revalidatePath(`/deals/${dealId}`);
  return { notice: "Preparing in Signatures: it appears here in a few seconds." };
}

export async function sendPaperAction(
  dealId: string,
  kind: string,
  _prev: PaperActionState,
  _formData: FormData,
): Promise<PaperActionState> {
  const user = await requireUser();
  const k = paperKind(kind);
  if (!k) return { error: "That kind of agreement cannot be sent from here." };
  let result: Awaited<ReturnType<typeof sendPaper>>;
  try {
    result = await sendPaper(db, { dealId, kind: k, actorUserId: user.id });
  } catch (err) {
    return actionError(err, "Could not send that agreement.");
  }
  revalidatePath(`/deals/${dealId}`);
  if (!result.ok) return { error: result.error };
  return {
    notice: result.emailed
      ? "Sent. Every signer has been emailed their invitation."
      : "Sent, but Signatures cannot send mail yet, so nobody was emailed: copy each signer's link from the agreement and send it yourself.",
  };
}

export async function redrawPaperSubjectAction(
  dealId: string,
  kind: string,
  _prev: PaperActionState,
  formData: FormData,
): Promise<PaperActionState> {
  const user = await requireUser();
  const k = paperKind(kind);
  if (!k) return { error: "That kind of agreement cannot be rewritten here." };
  let result: Awaited<ReturnType<typeof redrawPaperSubject>>;
  try {
    result = await redrawPaperSubject(db, {
      dealId,
      kind: k,
      subject: String(formData.get("subject") ?? ""),
      actorUserId: user.id,
    });
  } catch (err) {
    return actionError(err, "Could not redraw that agreement.");
  }
  revalidatePath(`/deals/${dealId}`);
  return result.ok ? { notice: result.notice } : { error: result.error };
}

export async function paperSigningLinkAction(
  dealId: string,
  kind: string,
  _prev: PaperActionState,
  _formData: FormData,
): Promise<PaperActionState> {
  await requireUser();
  const k = paperKind(kind);
  if (!k) return { error: "There is no signing link for that." };
  try {
    const result = await paperSigningLink(db, { dealId, kind: k });
    return result.ok ? { url: result.url } : { error: result.error };
  } catch (err) {
    return actionError(err, "Could not fetch the signing link.");
  }
}
