"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { requireActionUser } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { decideChanges, type Decision } from "@/lib/proposals/accept";
import type { Conflict } from "@/lib/proposals/changes";
import type { CommentState } from "@/app/(app)/p/[id]/comments/actions";
import { startReviewThread } from "@/lib/proposals/threads";
import { saveDraft, startSuggesting, withdrawProposal } from "@/lib/proposals/write";

/**
 * Suggest mode's and the review's writes (design §6.7), each asking for its person itself.
 * lib/proposals decides every right again under the page's lock: these only carry what the screen sent.
 */

const actorOf = (user: User) => ({ id: user.id, kind: user.kind });
const whole = (n: unknown) => typeof n === "number" && Number.isInteger(n) && n >= 1;

export type StartState = ActionState<{ proposalId?: string | null; baseVersion?: number; markdown?: string }>;

/** Entering suggest mode: the person's draft, or the version a new one starts from. */
export async function startSuggestingAction(pageId: string): Promise<StartState> {
  try {
    const user = await requireActionUser();
    if (typeof pageId !== "string") throw new Error("Choose a page.");
    const r = await startSuggesting({ actor: actorOf(user), organisationId: user.organisationId, pageId }, getDb());
    return r.ok ? { ok: true, proposalId: r.proposalId, baseVersion: r.baseVersion, markdown: r.markdown } : { ok: false, error: r.message };
  } catch (err) {
    return actionError(err, "Could not start suggesting.");
  }
}

export type DraftState = ActionState<{ proposalId?: string | null; changes?: number; closed?: boolean }>;

/** A draft saved as its person types. `closed`: it was reviewed or withdrawn meanwhile, so suggest mode ends. */
export async function saveSuggestionAction(pageId: string, draft: { proposalId: string | null; baseVersion: number; markdown: string }): Promise<DraftState> {
  try {
    const user = await requireActionUser();
    if (typeof pageId !== "string" || !draft || typeof draft.markdown !== "string" || !whole(draft.baseVersion) || (draft.proposalId !== null && typeof draft.proposalId !== "string")) {
      throw new Error("Nothing to save.");
    }
    const r = await saveDraft({ actor: actorOf(user), organisationId: user.organisationId, pageId, proposalId: draft.proposalId, baseVersion: draft.baseVersion, markdown: draft.markdown }, getDb());
    if (r.ok) return { ok: true, proposalId: r.proposalId, changes: r.changes };
    return { ok: false, error: r.message, closed: r.reason === "closed" };
  } catch (err) {
    return actionError(err, "Could not save your suggestion.");
  }
}

export type DecideState = ActionState<{ version?: number | null; conflicts?: Conflict[]; revised?: boolean }>;

function decisionsOf(raw: unknown): Decision[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 1000) throw new Error("Choose a change to accept or turn down.");
  return raw.map((d: Record<string, unknown>) => {
    const decision = d?.decision;
    const resolution = d?.resolution;
    if (!whole(d?.number) || typeof d?.hash !== "string" || (decision !== "accept" && decision !== "reject")) throw new Error("Choose a change to accept or turn down.");
    if (resolution !== undefined && resolution !== "suggestion" && resolution !== "page" && resolution !== "edit") throw new Error("Choose which text to keep.");
    if (d.markdown !== undefined && typeof d.markdown !== "string") throw new Error("Write the passage as it should read.");
    return { number: d.number as number, hash: d.hash, decision, resolution, markdown: d.markdown as string | undefined };
  });
}

/** Accepts or turns down changes, each by the hash the reviewer was shown. */
export async function decideChangesAction(pageId: string, proposalId: string, raw: unknown): Promise<DecideState> {
  try {
    const user = await requireActionUser();
    const r = await decideChanges({ actor: actorOf(user), organisationId: user.organisationId, proposalId: String(proposalId), decisions: decisionsOf(raw) }, getDb());
    revalidatePath(`/p/${pageId}`, "layout");
    if (r.ok) {
      // What the decision did, as accepting says it: a version made, or a change turned down (nothing to make).
      const notice = r.replayed ? "That was already decided." : r.version !== null ? `Accepted into version ${r.version}.` : "Turned down.";
      return { ok: true, version: r.version, notice };
    }
    if (r.reason === "conflict") return { ok: false, error: r.message, conflicts: r.conflicts };
    return { ok: false, error: r.message, revised: r.reason === "revised" };
  } catch (err) {
    return actionError(err, "Could not decide those changes.");
  }
}

/** Turns down every change still waiting: the whole suggestion. */
export async function rejectProposalAction(pageId: string, proposalId: string): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    const r = await decideChanges({ actor: actorOf(user), organisationId: user.organisationId, proposalId: String(proposalId), all: "reject" }, getDb());
    revalidatePath(`/p/${pageId}`, "layout");
    return r.ok ? { ok: true, notice: "Suggestion turned down." } : { ok: false, error: r.message };
  } catch (err) {
    return actionError(err, "Could not turn the suggestion down.");
  }
}

/** Its proposer takes it back. */
export async function withdrawProposalAction(pageId: string, proposalId: string): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    const r = await withdrawProposal({ actor: actorOf(user), organisationId: user.organisationId, proposalId: String(proposalId) }, getDb());
    revalidatePath(`/p/${pageId}`, "layout");
    return r.ok ? { ok: true, notice: "Suggestion withdrawn." } : { ok: false, error: r.message };
  } catch (err) {
    return actionError(err, "Could not withdraw the suggestion.");
  }
}

/**
 * Starts a review thread on a change (`change`), or on the suggestion as a whole (null): one of comments'
 * threads, so its replies, resolve and mentions are comments' own actions (app/(app)/p/[id]/comments/actions.ts).
 */
export async function startReviewThreadAction(input: { pageId: unknown; proposalId: unknown; change: unknown; body: unknown; idempotencyKey: unknown }): Promise<CommentState> {
  try {
    const user = await requireActionUser();
    const { pageId, proposalId, change, body, idempotencyKey } = input;
    if (typeof pageId !== "string" || typeof proposalId !== "string" || typeof body !== "string" || typeof idempotencyKey !== "string" || (change !== null && !whole(change))) {
      throw new Error("Write a comment on a change.");
    }
    const r = await startReviewThread({ actor: actorOf(user), organisationId: user.organisationId, proposalId, change: change as number | null, body, idempotencyKey }, getDb());
    revalidatePath(`/p/${pageId}/proposals/${proposalId}`);
    if (!r.ok) return { ok: false, error: r.message };
    const notTold = r.mentions.notTold.filter((m) => m.why !== "self").map((m) => m.words);
    return { ok: true, threadId: r.threadId, ...(notTold.length ? { notTold } : {}) };
  } catch (err) {
    return actionError(err, "Could not add the comment.");
  }
}
