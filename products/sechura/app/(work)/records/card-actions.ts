"use server";

import { sql } from "drizzle-orm";
import { z } from "zod/v3";
import { requirePageActor } from "@/lib/auth/page";
import { decide } from "@/lib/core/approvals/approvals";
import type { Actor } from "@/lib/access/actor";
import { revokeApprovalLinks } from "@/lib/core/approvals/links";
import { getApproval, type ApprovalView } from "@/lib/core/approvals/read";
import { recordActivity, type ActivityPage } from "@/lib/core/card/history";
import type { Id } from "@/lib/core/types";
import { rows, withCommandTx, withReadSnapshot, type Tx } from "@/lib/db/tx";
import { toUiError, type UiState } from "@/lib/ui/run";

/**
 * An approval is shown exactly when its record is readable (`getApproval`). A decision is bound to the
 * generation the card showed: a record changed since answers "stale" and records nothing.
 */
export interface CardApproval {
  id: Id; policy: string; generation: number; dueAt: string; step: string | null;
  /** Names still to decide on the active step. */
  waitingOn: string[];
  /** The viewer is asked on the active step now; `commentOnly` when they may only comment. */
  asked: boolean; commentOnly: boolean;
}

const ID = z.string().uuid();
const NOT_FOUND = { error: "That record doesn't exist or you can't see it.", code: "not_found" } as const;

export async function loadCardApprovalsAction(recordId: unknown): Promise<UiState<{ open: CardApproval[]; closed: number }>> {
  const p = ID.safeParse(recordId);
  if (!p.success) return NOT_FOUND;
  const actor = await requirePageActor();
  try {
    return {
      ok: true,
      data: await withReadSnapshot(async (tx) => {
        const out: CardApproval[] = [];
        for (const a of await approvalsOf(tx, actor, p.data, "open")) {
          const active = a.steps.find((s) => s.state === "active");
          const voted = new Set(a.votes.filter((v) => v.valid && v.ordinal === active?.ordinal && v.decision !== "comment").flatMap((v) => [v.voterId, v.onBehalfOf, v.voterEmail]));
          out.push({
            id: a.id, policy: a.policy, generation: a.generation, dueAt: a.dueAt.toISOString(), step: active?.name ?? null,
            waitingOn: (active?.approvers ?? []).filter((x) => x.requested && !voted.has(x.principalId) && !voted.has(x.email)).map((x) => x.name),
            asked: a.myTurn.asked, commentOnly: a.myTurn.kind === "comment_only",
          });
        }
        return { open: out, closed: (await approvalsOf(tx, actor, p.data, "closed")).length };
      }),
    };
  } catch (e) {
    return toUiError(e);
  }
}

async function approvalsOf(tx: Tx, actor: Actor, recordId: Id, which: "open" | "closed"): Promise<ApprovalView[]> {
  const ids = await rows<{ id: Id }>(tx, sql`
    SELECT id FROM approval WHERE record_id = ${recordId} AND workspace_id = ${actor.principal.workspaceId}
      AND ${which === "open" ? sql`state = 'open' ORDER BY created_at, id LIMIT 5` : sql`state <> 'open' ORDER BY created_at DESC, id LIMIT 20`}`);
  const out: ApprovalView[] = [];
  for (const { id } of ids) {
    const a = await getApproval(tx, actor, id).catch(() => null);
    if (a) out.push(a);
  }
  return out;
}

export async function loadApprovalReviewAction(recordId: unknown): Promise<UiState<ApprovalView[]>> {
  const p = ID.safeParse(recordId);
  if (!p.success) return NOT_FOUND;
  const actor = await requirePageActor();
  try {
    return { ok: true, data: await withReadSnapshot(async (tx) => [...await approvalsOf(tx, actor, p.data, "open"), ...await approvalsOf(tx, actor, p.data, "closed")]) };
  } catch (e) {
    return toUiError(e);
  }
}

/** The requester (or a manager) stops every emailed approve or reject link of an open approval. */
export async function revokeApprovalLinksAction(approvalId: unknown): Promise<UiState<true>> {
  const p = ID.safeParse(approvalId);
  if (!p.success) return NOT_FOUND;
  const actor = await requirePageActor();
  try {
    await withCommandTx((tx) => revokeApprovalLinks(tx, actor, p.data));
    return { ok: true, data: true };
  } catch (e) {
    return toUiError(e);
  }
}

export async function decideApprovalAction(input: unknown): Promise<UiState<{ stale: boolean }>> {
  const p = z.object({ approvalId: ID, generation: z.number().int().nonnegative(), decision: z.enum(["approve", "reject", "comment"]), comment: z.string().max(4000).optional() }).strict().safeParse(input);
  if (!p.success) return { error: "That request wasn't understood." };
  const actor = await requirePageActor();
  try {
    const { comment, ...rest } = p.data;
    const r = await withCommandTx((tx) => decide(tx, actor, { ...rest, ...(comment?.trim() ? { comment: comment.trim() } : {}) }));
    return { ok: true, data: { stale: r.status === "stale" } };
  } catch (e) {
    return toUiError(e);
  }
}

/** An unreadable record answers not_found, and what the reader can't see is left out. */
export async function loadOlderActivityAction(input: unknown): Promise<UiState<ActivityPage>> {
  const p = z.object({ recordId: ID, before: z.number().int().positive() }).strict().safeParse(input);
  if (!p.success) return NOT_FOUND;
  const actor = await requirePageActor();
  try {
    return { ok: true, data: await withReadSnapshot((tx) => recordActivity(tx, actor, p.data.recordId, { limit: 30, before: p.data.before })) };
  } catch (e) {
    return toUiError(e);
  }
}
