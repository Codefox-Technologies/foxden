"use server";

import { z } from "zod/v3";
import type { SechuraForm } from "@codefox/shared/contracts/pampas-sechura.ts";
import { loadAccessScope } from "@/lib/access/boards";
import { requirePageActor } from "@/lib/auth/page";
import { peopleAdminUrl } from "@/lib/config/env";
import { ENTITY_KEY_RE } from "@/lib/config/keys";
import { loadTypeDefs } from "@/lib/core/defs";
import { withReadSnapshot } from "@/lib/db/tx";
import { addableBoard, formFields } from "@/lib/pampas/boards";
import { boardForms, makeBoardForm } from "@/lib/pampas/peer";
import { noPlaceIn, refusedBy } from "@/lib/people/copy";
import { resolveBoard } from "@/lib/ui/board-data";
import { toUiError, type UiState } from "@/lib/ui/run";

/** Pampas is asked as the person looking and decides what it shows them; nothing it answers is stored here. */
const DOWN = "The Forms app did not answer. Try again in a moment.";
const boardKey = z.string().regex(ENTITY_KEY_RE);

export interface BoardFormsData { forms: SechuraForm[]; noAccess: boolean }

export async function boardFormsAction(board: string): Promise<UiState<BoardFormsData>> {
  const actor = await requirePageActor();
  const key = boardKey.safeParse(board);
  if (!key.success) return { error: "That request wasn't understood." };
  try {
    const { board: b } = await withReadSnapshot((tx) => resolveBoard(tx, actor, key.data));
    const answer = await boardForms(actor, b.id);
    if (!answer || answer.state === "unreachable") return { error: DOWN };
    if (answer.state === "refused") return { error: refusedBy("Forms") };
    return { ok: true, data: answer.state === "found" ? { forms: answer.forms, noAccess: false } : { forms: [], noAccess: true } };
  } catch (e) {
    return toUiError(e);
  }
}

export async function makeBoardFormAction(board: string): Promise<UiState<{ url: string }>> {
  const actor = await requirePageActor();
  const key = boardKey.safeParse(board);
  if (!key.success) return { error: "That request wasn't understood." };
  try {
    const found = await withReadSnapshot(async (tx) => {
      const { board: b } = await resolveBoard(tx, actor, key.data);
      const scope = await loadAccessScope(tx, actor);
      if (!addableBoard(scope, b.id)) return null;
      return { board: { id: b.id, name: b.name.slice(0, 200) }, ...formFields(scope, await loadTypeDefs(tx, b.objectTypeId)) };
    });
    if (!found) return { error: "You can't add records to this board, so a form of yours can't either." };
    if (found.blocked.length)
      return { error: `A form can't fill ${found.blocked.join(", ")}, and this board requires ${found.blocked.length === 1 ? "it" : "them"}. Make ${found.blocked.length === 1 ? "that field" : "those fields"} optional first.` };
    const made = await makeBoardForm(actor, found.board, found.fields);
    if (!made || made.state === "unreachable") return { error: DOWN };
    if (made.state === "refused") return { error: refusedBy("Forms") };
    if (made.state === "no_access") return { error: noPlaceIn("Forms", !!peopleAdminUrl()) };
    return { ok: true, data: { url: made.url } };
  } catch (e) {
    return toUiError(e);
  }
}
