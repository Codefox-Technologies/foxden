"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action";
import { features } from "@/config/env";
import { db, type DbOrTx } from "@/db/client";
import { requireUser } from "@/lib/session";
import { recordDecision } from "@/modules/client-record/decisions";
import { markDocumentSent, setDocumentStatus, updateDocument, type Actor } from "@/modules/client-record/documents";

/**
 * The client record's cards, one server action each. Every rule
 * is the service's (`modules/client-record`), which the MCP tools call too, so
 * the cards and an agent cannot disagree; a refusal comes back as the form's
 * or the toast's error. A file goes up through `/api/client-documents`, since
 * a server action is no place for 25 MB.
 */

/** The company and deal pages draw these cards, so both are redrawn. */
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

/** Approve a version (the latest unless named), mark one received, retire one, or put it back to draft. */
export async function setDocumentStatusAction(documentId: string, status: string, versionId?: string): Promise<ActionState> {
  return run((tx, actor) => setDocumentStatus(tx, actor, { documentId, status, versionId }), "Could not change that document.");
}

/** What a document is: its kind (one click on the card), audience, confidential mark or title. */
export async function updateDocumentAction(
  documentId: string,
  change: { kind?: string; audience?: string; confidential?: boolean; title?: string },
): Promise<ActionState> {
  return run((tx, actor) => updateDocument(tx, actor, { documentId, ...change }), "Could not change that document.");
}

/** The Rename dialog's form. */
export async function renameDocumentAction(documentId: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  return run((tx, actor) => updateDocument(tx, actor, { documentId, title: String(formData.get("title") ?? "") }), "Could not rename that document.");
}

/**
 * The Mark sent dialog: a version went to a person on the record or an
 * address, by a channel, at a time. `sentAt` arrives as the browser's local
 * date and time with the offset it sent beside it, so the instant is the one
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
 * The Add a decision dialog. Topics are optional (a decision nobody filed
 * lands on other, the service's default), and who decided is a person: the
 * signed-in member by default, any member by name, or somebody outside the
 * workspace by name.
 */
export async function recordDecisionAction(
  subject: { companyId?: string; dealId?: string },
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const user = await requireUser();
  const topics = formData.getAll("topics").map(String).filter(Boolean);
  // The form starts on the signed-in person's name; left as it is, that is them
  // by id, so a namesake on the team can never be the one recorded.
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
