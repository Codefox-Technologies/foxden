"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action";
import { features } from "@/config/env";
import { db, type DbOrTx } from "@/db/client";
import { requireUser } from "@/lib/session";
import { recordDecision } from "@/modules/client-record/decisions";
import { markDocumentSent, setDocumentStatus, updateDocument, type Actor } from "@/modules/client-record/documents";

/**
 * Every rule is the service's (`modules/client-record`), which the MCP tools call too. A file goes up
 * through `/api/client-documents`: a server action is no place for 25 MB.
 */

function redraw(): void {
  revalidatePath("/companies/[id]", "page");
  revalidatePath("/deals/[id]", "page");
}

async function run(write: (tx: DbOrTx, actor: Actor) => Promise<unknown>, fallback: string): Promise<ActionState> {
  const user = await requireUser();
  if (!features.module("documents")) return { error: "Documents are switched off on this workspace." };
  try {
    await db.transaction((tx) => write(tx, { userId: user.id, role: user.role }));
  } catch (err) {
    return actionError(err, fallback);
  }
  redraw();
  return {};
}

const text = (form: FormData, name: string): string | undefined => {
  const value = form.get(name);
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
};

/** The latest version unless one is named. */
export async function setDocumentStatusAction(documentId: string, status: string, versionId?: string): Promise<ActionState> {
  return run((tx, actor) => setDocumentStatus(tx, actor, { documentId, status, versionId }), "Could not change that document.");
}

export async function updateDocumentAction(
  documentId: string,
  change: { kind?: string; audience?: string; confidential?: boolean; title?: string },
): Promise<ActionState> {
  return run((tx, actor) => updateDocument(tx, actor, { documentId, ...change }), "Could not change that document.");
}

export async function renameDocumentAction(documentId: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  return run((tx, actor) => updateDocument(tx, actor, { documentId, title: String(formData.get("title") ?? "") }), "Could not rename that document.");
}

/**
 * `sentAt` is the browser's local date and time with the offset sent beside it, so the instant is the one
 * the person meant.
 */
export async function markDocumentSentAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const local = text(formData, "sentAt");
  const offset = Number(text(formData, "offsetMinutes") ?? "0");
  let sentAt: string | undefined;
  if (local) {
    const at = new Date(`${local}:00Z`);
    if (Number.isNaN(at.getTime())) return { error: "That is not a date and time." };
    sentAt = new Date(at.getTime() + (Number.isFinite(offset) ? offset : 0) * 60_000).toISOString();
  }
  return run(
    (tx, actor) =>
      markDocumentSent(tx, actor, {
        versionId: String(formData.get("versionId") ?? ""),
        channel: String(formData.get("channel") ?? ""),
        contactId: text(formData, "contactId"),
        email: text(formData, "email"),
        sentAt,
      }),
    "Could not record that send.",
  );
}

/**
 * No topic lands on other, the service's default. Who decided is the signed-in member unless somebody else
 * is named.
 */
export async function recordDecisionAction(
  subject: { companyId?: string; dealId?: string },
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const user = await requireUser();
  const topics = formData.getAll("topics").map(String).filter(Boolean);
  // Left as the signed-in person's name, it is them by id, so a namesake on the team can never be recorded.
  const named = text(formData, "decidedBy");
  const decidedBy = !named || named === user.name ? user.id : named;
  return run(
    (tx, actor) =>
      recordDecision(tx, actor, {
        ...subject,
        topics,
        decision: String(formData.get("decision") ?? ""),
        decidedBy,
        scope: text(formData, "scope"),
        reason: text(formData, "reason"),
        source: text(formData, "source"),
      }),
    "Could not record that decision.",
  );
}
