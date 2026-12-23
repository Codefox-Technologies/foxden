"use server";

import { z } from "zod/v3";
import { ENTITY_KEY_RE } from "@/lib/config/keys";
import { requirePageActor } from "@/lib/auth/page";
import { withCommandTx, withReadSnapshot } from "@/lib/db/tx";
import { capabilitiesOf } from "@/lib/access/capabilities";
import { applyProposal, approveProposal, proposeChanges } from "@/lib/changesets/proposals";
import { DomainError } from "@/lib/core/errors";
import { listViews, updateView } from "@/lib/core/views/commands";
import { loadTypeDefs } from "@/lib/core/defs";
import { resolveBoard } from "@/lib/ui/board-data";
import { toUiError, type UiState } from "@/lib/ui/run";
import { subItemTypes } from "@/lib/ui/subitems";

/** Read apart from the board page, because its first paint is budgeted. */
const BOARD = z.string().regex(ENTITY_KEY_RE);
const BAD = { error: "That request wasn't understood." } as const;

export type SubItemType = { name: string; fields: Array<{ key: string; name: string; type: string }> };

export async function subItemFieldsAction(input: unknown): Promise<UiState<SubItemType[]>> {
  const p = z.object({ board: BOARD }).safeParse(input);
  if (!p.success) return BAD;
  const actor = await requirePageActor();
  try {
    return { ok: true, data: await withReadSnapshot(async (tx) => {
      const { board } = await resolveBoard(tx, actor, p.data.board);
      return subItemTypes(tx, actor, await loadTypeDefs(tx, board.objectTypeId));
    }) };
  } catch (e) {
    return toUiError(e);
  }
}

/**
 * An admin writes the positions at once; anyone else's order is a change set, applied at once when they may
 * approve it themselves.
 */
export async function reorderViewsAction(input: unknown): Promise<UiState<{ applied: boolean }>> {
  const p = z.object({ board: BOARD, order: z.array(z.string().regex(/^[a-z][a-z0-9_]{0,62}$/)).min(2).max(100) }).safeParse(input);
  if (!p.success) return BAD;
  const actor = await requirePageActor();
  const { board, order } = p.data;
  try {
    const moves = await withReadSnapshot(async (tx) => {
      const shared = (await listViews(tx, actor, board)).filter((v) => !v.personal);
      if (order.length !== shared.length || !shared.every((v) => order.includes(v.key))) throw new DomainError("validation", "The board's views changed meanwhile. Reload and try again.");
      return order.flatMap((key, position) => (shared.find((v) => v.key === key)!.position === position ? [] : [{ key, position }]));
    });
    if (!moves.length) return { ok: true, data: { applied: true } };
    if (capabilitiesOf(actor).has("config.approve")) {
      await withCommandTx(async (tx) => { for (const m of moves) await updateView(tx, actor, { board, key: m.key, set: { position: m.position } }); });
      return { ok: true, data: { applied: true } };
    }
    const operations = moves.map((m) => ({ op: "update_view" as const, board, key: m.key, set: { position: m.position } }));
    const pr = await proposeChanges(actor, { summary: `Reorder the views on ${board}`, operations });
    const needs = (x: typeof pr) => x.authorities.filter((a) => !a.satisfied).map((a) => a.label).join(", ");
    if (!pr.youCan.approve) return { ok: true, data: { applied: false }, details: { proposalId: pr.id, needs: needs(pr) } };
    const approved = await approveProposal(actor, { proposalId: pr.id, version: pr.version, hash: pr.hash });
    if (!approved.youCan.apply) return { ok: true, data: { applied: false }, details: { proposalId: pr.id, needs: needs(approved) } };
    await applyProposal(actor, { proposalId: pr.id, version: pr.version });
    return { ok: true, data: { applied: true } };
  } catch (e) {
    return toUiError(e);
  }
}
