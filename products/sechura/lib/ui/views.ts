import type { Actor } from "@/lib/access/actor";
import { capabilitiesOf } from "@/lib/access/capabilities";
import { applyProposal, approveProposal, proposeChanges } from "@/lib/changesets/proposals";
import type { ConfigOp } from "@/lib/changesets/ops";
import { loadTypeDefs } from "@/lib/core/defs";
import {
  archivePersonalView, createPersonalView, createView, listViews, setViewLocked, updatePersonalView, updateView,
} from "@/lib/core/views/commands";
import { DomainError, isDomainError } from "@/lib/core/errors";
import type { BoardView, ViewDefinition, ViewKind } from "@/lib/core/views/types";
import { loadAccessScope } from "@/lib/access/boards";
import { compileContextFor } from "@/lib/core/query/list";
import { keepHidden, viewForReader } from "./field-rules";
import { withCommandTx, withReadSnapshot } from "@/lib/db/tx";
import { defaultViews, resolveBoard } from "./board-data";
import { toUiError, type UiState } from "./run";

/**
 * A board still showing its synthesised defaults saves ALL of them on the first save, so the other default
 * tab doesn't vanish. An admin writes directly; everyone else's save is a change set, and one that waits
 * for the owner carries `details.proposalId` instead of a view.
 */
type SaveInput = { board: string; key: string; name: string; kind: ViewKind; definition: unknown; personal?: boolean; createOnly?: boolean };

/** A locked view says why (toUiError keeps `forbidden` generic). */
function viewError(e: unknown): UiState<never> {
  if (isDomainError(e) && e.details?.code === "view_locked") return { error: e.message, code: e.code, details: e.details };
  return toUiError(e);
}

export async function saveView(actor: Actor, input: SaveInput): Promise<UiState<BoardView>> {
  // A personal view needs no approval.
  if (input.personal) {
    try {
      return { ok: true, data: await withCommandTx((tx) => updatePersonalView(tx, actor, { board: input.board, key: input.key, set: { definition: input.definition } })) };
    } catch (e) {
      return viewError(e);
    }
  }
  if (!capabilitiesOf(actor).has("config.approve")) return proposeViewSave(actor, input);
  try {
    const saved = await withCommandTx(async (tx) => {
      const existing = (await listViews(tx, actor, input.board)).filter((v) => !v.personal);
      const stored = existing.find((v) => v.key === input.key);
      if (stored) {
        if (input.createOnly) throw new DomainError("validation", "That view already exists. Choose another name.");
        // As this admin sees it (a field rule may hide a column from them too): the rest stays as stored.
        const { board } = await resolveBoard(tx, actor, input.board);
        const scope = await loadAccessScope(tx, actor);
        const defs = await loadTypeDefs(tx, board.objectTypeId);
        const { lookup } = await compileContextFor(tx, scope, defs);
        const definition = keepHidden(scope, defs, lookup, stored.definition, input.definition as ViewDefinition);
        const updated = await updateView(tx, actor, { board: input.board, key: input.key, set: { definition } });
        return viewForReader(scope, defs, lookup, updated);
      }
      if (existing.length === 0) {
        const { board } = await resolveBoard(tx, actor, input.board);
        const defs = await loadTypeDefs(tx, board.objectTypeId);
        let mine: BoardView | null = null;
        for (const v of defaultViews(board, defs)) {
          // A default tab may have been renamed before its first save.
          const made = await createView(tx, actor, { board: input.board, key: v.key, name: v.key === input.key ? input.name : v.name, kind: v.kind, position: v.position,
            definition: v.key === input.key ? input.definition : v.definition });
          if (v.key === input.key) mine = made;
        }
        if (mine) return mine;
      }
      return createView(tx, actor, { board: input.board, key: input.key, name: input.name, kind: input.kind, definition: input.definition });
    });
    return { ok: true, data: saved };
  } catch (e) {
    return viewError(e);
  }
}

async function proposeViewSave(actor: Actor, input: SaveInput): Promise<UiState<BoardView>> {
  try {
    const operations = await withReadSnapshot(async (tx): Promise<ConfigOp[]> => {
      const existing = (await listViews(tx, actor, input.board)).filter((v) => !v.personal);
      if (existing.some((v) => v.key === input.key)) {
        if (input.createOnly) throw new DomainError("validation", "That view already exists. Choose another name.");
        return [{ op: "update_view", board: input.board, key: input.key, set: { definition: input.definition as never } }];
      }
      if (existing.length === 0) {
        const { board } = await resolveBoard(tx, actor, input.board);
        const defaults = defaultViews(board, await loadTypeDefs(tx, board.objectTypeId));
        const creates: ConfigOp[] = defaults.map((v) => ({ op: "create_view", board: input.board, key: v.key, name: v.key === input.key ? input.name : v.name, kind: v.kind, position: v.position,
            definition: (v.key === input.key ? input.definition : v.definition) as never }));
        if (!defaults.some((v) => v.key === input.key))
          creates.push({ op: "create_view", board: input.board, key: input.key, name: input.name, kind: input.kind, definition: input.definition as never });
        return creates;
      }
      return [{ op: "create_view", board: input.board, key: input.key, name: input.name, kind: input.kind, definition: input.definition as never }];
    });
    const p = await proposeChanges(actor, { summary: `Save view "${input.name}" on ${input.board}`, operations });
    if (!p.youCan.approve) {
      const needs = p.authorities.filter((a) => !a.satisfied).map((a) => a.label).join(", ");
      return { ok: true, details: { proposalId: p.id, needs } };
    }
    const approved = await approveProposal(actor, { proposalId: p.id, version: p.version, hash: p.hash });
    if (!approved.youCan.apply) {
      const needs = approved.authorities.filter((a) => !a.satisfied).map((a) => a.label).join(", ");
      return { ok: true, details: { proposalId: p.id, needs } };
    }
    await applyProposal(actor, { proposalId: p.id, version: p.version });
    const view = await withReadSnapshot(async (tx) => {
      const updated = (await listViews(tx, actor, input.board)).find((v) => v.key === input.key && !v.personal);
      if (!updated) return;
      const { board } = await resolveBoard(tx, actor, input.board);
      const scope = await loadAccessScope(tx, actor);
      const defs = await loadTypeDefs(tx, board.objectTypeId);
      return viewForReader(scope, defs, (await compileContextFor(tx, scope, defs)).lookup, updated);
    });
    return { ok: true, data: view };
  } catch (e) {
    return viewError(e);
  }
}

/** Only the actor sees it. No approval. */
export async function savePersonalView(actor: Actor, input: { board: string; name: string; kind: ViewKind; definition: unknown }): Promise<UiState<BoardView>> {
  try {
    return { ok: true, data: await withCommandTx((tx) => createPersonalView(tx, actor, input)) };
  } catch (e) {
    return viewError(e);
  }
}

export async function renamePersonalView(actor: Actor, input: { board: string; key: string; name: string }): Promise<UiState<BoardView>> {
  try {
    return { ok: true, data: await withCommandTx((tx) => updatePersonalView(tx, actor, { board: input.board, key: input.key, set: { name: input.name } })) };
  } catch (e) {
    return viewError(e);
  }
}

export async function deletePersonalView(actor: Actor, input: { board: string; key: string }): Promise<UiState<null>> {
  try {
    await withCommandTx((tx) => archivePersonalView(tx, actor, input));
    return { ok: true, data: null };
  } catch (e) {
    return viewError(e);
  }
}

export async function lockView(actor: Actor, input: { board: string; key: string; locked: boolean }): Promise<UiState<BoardView>> {
  try {
    return { ok: true, data: await withCommandTx((tx) => setViewLocked(tx, actor, input)) };
  } catch (e) {
    return viewError(e);
  }
}

export { sharedKeyFor } from "./view-keys";
import { sharedKeyFor } from "./view-keys";

/**
 * Through the same save as any shared view. Once it's shared the personal copy goes; while it waits for
 * approval, it stays.
 */
export async function publishPersonalView(actor: Actor, input: { board: string; key: string }): Promise<UiState<BoardView>> {
  let mine: BoardView | undefined;
  let key: string;
  try {
    ({ mine, key } = await withReadSnapshot(async (tx) => {
      const all = await listViews(tx, actor, input.board);
      const mine = all.find((v) => v.personal && v.key === input.key);
      return { mine, key: mine ? sharedKeyFor(mine.name, new Set(all.filter((v) => !v.personal).map((v) => v.key))) : "" };
    }));
  } catch (e) {
    return viewError(e);
  }
  if (!mine) return { error: "That view doesn't exist or you can't see it.", code: "not_found" };
  const res = await saveView(actor, { board: input.board, key, createOnly: true, name: mine.name, kind: mine.kind, definition: mine.definition });
  if (res.ok && res.data) {
    const gone = await deletePersonalView(actor, { board: input.board, key: mine.key });
    if (!gone.ok) return gone as UiState<never>;
  }
  return res;
}
