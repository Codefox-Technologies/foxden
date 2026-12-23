import { sql } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import { applyProposal, approveProposal, proposeChanges } from "@/lib/changesets/proposals";
import { DomainError } from "@/lib/core/errors";
import { listRecordIds } from "@/lib/core/query/list";
import { BULK_LIMITS, bulkApply } from "@/lib/core/records/bulk";
import { duplicateRecord } from "@/lib/core/records/duplicate";
import { listViews } from "@/lib/core/views/commands";
import type { Id, RecordRow } from "@/lib/core/types";
import { one, rows, withCommandTx, withReadSnapshot } from "@/lib/db/tx";
import { context, resolveBoard } from "./board-data";
import { assertNoRunningBatch, copyBudget, resolveSelection, runBulk, startBulkJob, type BulkResult } from "./bulk";
import { configureInPlace } from "./configure";
import { toUiError, type UiState } from "./run";
import type { Params } from "./view-state";

/**
 * item: one `duplicateRecord` in its own transaction, one undo step
 * group: its new option goes through the change-set path (if only proposed, nothing is copied), then its
 * records as a batch
 * board: `create_board` + its shared views as ONE change set; its records as a batch once it is applied
 */
export interface DuplicatedItem { record: RecordRow; cleared: string[]; children: number }

export async function duplicateItem(actor: Actor, input: { recordId: Id; withUpdates?: boolean }): Promise<UiState<DuplicatedItem>> {
  try {
    if (actor.channel !== "ui") throw new DomainError("forbidden", "That can only be done from the app.");
    // Sub-items included, at most a paste's worth of records in one go.
    return { ok: true, data: await withCommandTx((tx) => duplicateRecord({ tx, actor, cause: "command" }, { ...input, budget: { left: BULK_LIMITS.confirm } })) };
  } catch (e) {
    return toUiError(e);
  }
}

export type GroupDuplicate =
  | { status: "proposed"; needs: string }
  /** Asked BEFORE the new group is added. */
  | { status: "confirm"; count: number }
  | ({ status: "copied"; label: string } & { bulk: BulkResult });

export async function duplicateGroup(actor: Actor, input: { board: string; params: Params; key: string; confirmed?: boolean }): Promise<UiState<GroupDuplicate>> {
  try {
    if (actor.channel !== "ui") throw new DomainError("forbidden", "That can only be done from the app.");
    const { field, typeKey, label, total } = await withReadSnapshot(async (tx) => {
      const { board, defs, state } = await context(tx, actor, input.board, input.params);
      const f = state.groupBy && "field" in state.groupBy ? defs.fields.find((x) => x.key === (state.groupBy as { field: string }).field) : undefined;
      if (!f || f.type !== "select") throw new DomainError("validation", "Only a group of a dropdown column can be duplicated.");
      const choice = f.options.choices?.find((c) => c.id === input.key && !c.archived);
      if (!choice) throw new DomainError("validation", "That group isn't on this board.");
      const taken = new Set((f.options.choices ?? []).map((c) => c.label.toLowerCase()));
      let label = `${choice.label} (copy)`.slice(0, 200);
      for (let n = 2; taken.has(label.toLowerCase()); n++) label = `${choice.label} (copy ${n})`.slice(0, 200);
      const t = await one<{ key: string }>(tx, sql`SELECT key FROM object_type WHERE id = ${board.objectTypeId}`);
      // Settled before the new group exists.
      const { total } = await resolveSelection(tx, actor, input.board, input.params, { all: true, group: { key: input.key } });
      if (total > BULK_LIMITS.max)
        throw new DomainError("validation", `That group has ${total.toLocaleString("en-GB")} records: a batch can copy at most ${BULK_LIMITS.max.toLocaleString("en-GB")}. Narrow the filter first.`);
      if (total > BULK_LIMITS.inline) await assertNoRunningBatch(tx, actor);
      return { field: { ...f, colour: choice.colour }, typeKey: t!.key, label, total };
    });
    if (total > BULK_LIMITS.confirm && !input.confirmed) return { ok: true, data: { status: "confirm", count: total } };
    const choices = [...(field.options.choices ?? []).map((c) => ({ id: c.id, label: c.label, colour: c.colour ?? "grey", ...(c.archived ? { archived: true } : {}) })),
      { label, colour: field.colour ?? "grey" }];
    const cfg = await configureInPlace(actor, {
      board: input.board, summary: `Added the group "${label}"`,
      operations: [{ op: "update_field", objectType: typeKey, key: field.key, set: { choices } }],
    });
    if (!cfg.ok || !cfg.data) return cfg as UiState<never>;
    if (cfg.data.status !== "applied") return { ok: true, data: { status: "proposed", needs: cfg.data.status === "proposed" ? cfg.data.needs : "a confirm" } };
    const newId = await withReadSnapshot(async (tx) => {
      const { defs } = await context(tx, actor, input.board, input.params);
      return defs.fields.find((x) => x.key === field.key)!.options.choices!.find((c) => c.label === label)!.id;
    });
    const bulk = await runBulk(actor, {
      // Never ask again after the group exists.
      board: input.board, params: input.params, selection: { all: true, group: { key: input.key } }, confirmed: true,
      op: { kind: "duplicate", keepTitle: true, set: { [field.key]: newId } },
    });
    if (!bulk.ok || !bulk.data) return bulk as UiState<never>;
    return { ok: true, data: { status: "copied", label, bulk: bulk.data } };
  } catch (e) {
    return toUiError(e);
  }
}

export type BoardDuplicate =
  | { status: "proposed"; needs: string }
  | { status: "confirm"; count: number }
  | { status: "copied"; key: string; items: BulkResult | null };

const KEY_MAX = 63;

/** Its records when asked for and allowed. */
export async function duplicateBoard(actor: Actor, input: { board: string; name: string; withItems: boolean; confirmed?: boolean }): Promise<UiState<BoardDuplicate>> {
  try {
    if (actor.channel !== "ui") throw new DomainError("forbidden", "That can only be done from the app.");
    const name = input.name.trim().slice(0, 200);
    if (!name) throw new DomainError("validation", "Give the new board a name.");
    const plan = await withReadSnapshot(async (tx) => {
      const { board } = await resolveBoard(tx, actor, input.board);
      const t = await one<{ key: string }>(tx, sql`SELECT key FROM object_type WHERE id = ${board.objectTypeId}`);
      const keys = new Set((await rows<{ key: string }>(tx, sql`SELECT key FROM board WHERE workspace_id = ${actor.principal.workspaceId}`)).map((b) => b.key));
      const base = (`${board.key}_copy`).slice(0, KEY_MAX - 3);
      let key = base;
      for (let n = 2; keys.has(key); n++) key = `${base}_${n}`;
      const views = (await listViews(tx, actor, board.id)).filter((v) => !v.personal && v.id);
      const count = input.withItems
        ? (await listRecordIds(tx, actor, { boardIds: [board.id], filter: { op: "is_empty", left: { attr: "parent" } } }, BULK_LIMITS.max + 1)).total
        : 0;
      // The one-batch rule is checked before the board exists.
      if (count > BULK_LIMITS.inline) await assertNoRunningBatch(tx, actor);
      return { board, typeKey: t!.key, key, views, count };
    });
    if (plan.count > BULK_LIMITS.max) throw new DomainError("validation", `That board has ${plan.count.toLocaleString("en-GB")} records: copy at most ${BULK_LIMITS.max.toLocaleString("en-GB")} at once. Duplicate the structure only, then import.`);
    if (input.withItems && plan.count > BULK_LIMITS.confirm && !input.confirmed) return { ok: true, data: { status: "confirm", count: plan.count } };
    const operations = [
      { op: "create_board", key: plan.key, name, objectType: plan.typeKey, visibility: plan.board.visibility, editPreset: plan.board.editPreset, owner: actor.principal.id },
      ...plan.views.map((v, i) => ({ op: "create_view", board: plan.key, key: v.key, name: v.name, kind: v.kind, definition: v.definition, position: i })),
    ];
    const p = await proposeChanges(actor, { summary: `Duplicated the board "${plan.board.name}" as "${name}"`, operations });
    if (!p.youCan.approve) return { ok: true, data: { status: "proposed", needs: p.authorities.filter((a) => !a.satisfied).map((a) => a.label).join(", ") || "approval" } };
    const approved = await approveProposal(actor, { proposalId: p.id, version: p.version, hash: p.hash });
    if (!approved.youCan.apply) return { ok: true, data: { status: "proposed", needs: approved.authorities.filter((a) => !a.satisfied).map((a) => a.label).join(", ") || "approval" } };
    await applyProposal(actor, { proposalId: p.id, version: p.version });
    if (!input.withItems || plan.count === 0) return { ok: true, data: { status: "copied", key: plan.key, items: null } };
    const items = await copyItems(actor, plan.board.id, plan.key);
    return { ok: true, data: { status: "copied", key: plan.key, items } };
  } catch (e) {
    return toUiError(e);
  }
}

async function copyItems(actor: Actor, boardId: Id, toBoard: string): Promise<BulkResult> {
  const { ids } = await withReadSnapshot((tx) => listRecordIds(tx, actor, {
    boardIds: [boardId], filter: { op: "is_empty", left: { attr: "parent" } }, sort: [{ operand: { attr: "number" }, dir: "asc" }],
  }, BULK_LIMITS.max));
  const op = { kind: "duplicate" as const, toBoard, keepTitle: true };
  if (ids.length > BULK_LIMITS.inline) return { status: "queued", jobId: await startBulkJob(actor, boardId, ids, op), count: ids.length };
  const outcomes = await withCommandTx((tx) => bulkApply({ tx, actor, cause: "command" }, boardId, ids, op, { budget: copyBudget(op) }));
  const skipped = outcomes.filter((o) => !o.ok);
  return { status: "done", summary: { changed: outcomes.length - skipped.length, skipped: [], skippedCount: skipped.length, created: [], undoable: false } };
}
