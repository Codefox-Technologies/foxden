"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { requireActionUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import type { ReferenceApp } from "@/lib/db/schema";
import { addReference, findDocuments, REFERENCE_APPS, type Offer } from "@/lib/rooms/references/add";

/**
 * A room's references, as its owner adds them: the picker searches the product as them,
 * and the add asks again whether they may see the document and what to pin. lib/rooms/references/add.ts decides.
 */

const appOf = (raw: unknown): ReferenceApp | null => REFERENCE_APPS.find((a) => a === raw) ?? null;

export type FindState = ActionState<{ offers?: Offer[]; unanswered?: boolean }>;

/** The picker's search: documents in that product the person may see there. */
export async function findDocumentsAction(roomId: string, app: string, q: string): Promise<FindState> {
  try {
    const user = await requireActionUser();
    const from = appOf(app);
    if (!from) return { error: "Documents come from Fennec or Corsac." };
    const found = await findDocuments(getDb(), viewerOf(user), roomId, from, q);
    return { ok: true, offers: found.offers, unanswered: found.unanswered };
  } catch (err) {
    return actionError(err, "Could not search for documents.");
  }
}

export async function addReferenceAction(roomId: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    const app = appOf(form.get("app"));
    if (!app) return { error: "Choose where the document comes from." };
    const documentId = String(form.get("documentId") ?? "").trim();
    if (!documentId) return { error: "Choose a document." };
    await addReference(getDb(), viewerOf(user), roomId, {
      app,
      documentId,
      title: String(form.get("title") ?? "").trim() || null,
      summary: String(form.get("summary") ?? "").trim() || null,
      gated: form.get("gated") === "on",
    });
    revalidatePath("/rooms");
    revalidatePath(`/rooms/${roomId}`, "layout");
    return { ok: true, notice: "Added to the room, pinned to the version it is now." };
  } catch (err) {
    return actionError(err, "Could not add the document.");
  }
}
