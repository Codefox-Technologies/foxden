"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { requireActionUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { connection, CorsacError } from "@/lib/integrations/corsac/client";
import { sendNewDocuments } from "@/lib/integrations/corsac/documents";
import { sharedTemplates, templateDetail, type TemplateDetail, type TemplateSummary } from "@/lib/integrations/corsac/templates";

/** The templates are asked for by the signing step's form, so the tab itself never waits on Corsac. */

export type Answer<T> = { ok: true; value: T } | { ok: false; error: string; notConnected?: boolean };

const NOT_CONNECTED = { ok: false as const, error: "Signatures is not connected here.", notConnected: true };
const UNREACHABLE = "Signatures did not answer just now. Try again in a moment.";

export async function corsacTemplatesAction(): Promise<Answer<TemplateSummary[]>> {
  await requireActionUser();
  const conn = connection();
  if (!conn) return NOT_CONNECTED;
  try {
    return { ok: true, value: await sharedTemplates(conn) };
  } catch {
    return { ok: false, error: UNREACHABLE };
  }
}

export async function corsacTemplateAction(id: string): Promise<Answer<TemplateDetail>> {
  await requireActionUser();
  const conn = connection();
  if (!conn) return NOT_CONNECTED;
  try {
    return { ok: true, value: await templateDetail(conn, id) };
  } catch (err) {
    return { ok: false, error: err instanceof CorsacError && err.status === 404 ? "That template is no longer shown here: share it with the whole organisation in Signatures." : UNREACHABLE };
  }
}

export async function sendNewDocumentAction(roomId: string, stepId: string): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    const n = await sendNewDocuments(getDb(), viewerOf(user), stepId);
    revalidatePath(`/rooms/${roomId}`, "layout");
    return { ok: true, notice: n === 1 ? "A new document is on its way to be signed." : `${n} new documents are on their way to be signed.` };
  } catch (err) {
    return actionError(err, "Could not send a new document.");
  }
}
