"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { requireActionUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { connection, CorsacError } from "@/lib/integrations/corsac/client";
import { sendNewDocuments } from "@/lib/integrations/corsac/documents";
import { sharedTemplates, templateDetail, type TemplateDetail, type TemplateSummary } from "@/lib/integrations/corsac/templates";

/**
 * The Gate tab's Corsac actions: the templates the organisation shares, read from Corsac
 * for a signing step's form (so the tab itself never waits on Corsac), and the owner's "send a new document".
 */

export type Answer<T> = { ok: true; value: T } | { ok: false; error: string; notConnected?: boolean };

const NOT_CONNECTED = { ok: false as const, error: "Corsac is not connected on this Vulpes.", notConnected: true };
const UNREACHABLE = "Corsac did not answer just now. Try again in a moment.";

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
    return { ok: false, error: err instanceof CorsacError && err.status === 404 ? "Corsac does not show that template to Vulpes any more: share it with the whole organisation there." : UNREACHABLE };
  }
}

export async function sendNewDocumentAction(roomId: string, stepId: string): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    const n = await sendNewDocuments(getDb(), viewerOf(user), stepId);
    revalidatePath(`/rooms/${roomId}`, "layout");
    return { ok: true, notice: n === 1 ? "A new document is on its way through Corsac." : `${n} new documents are on their way through Corsac.` };
  } catch (err) {
    return actionError(err, "Could not send a new document.");
  }
}
