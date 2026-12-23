"use server";

import { z } from "zod";
import { requirePageActor } from "@/lib/auth/page";
import { describeConfiguration } from "@/lib/changesets/proposals";
import { getRecord } from "@/lib/core/records/read";
import { withReadSnapshot } from "@/lib/db/tx";
import { newId } from "@/lib/ids";
import { REPEATS } from "@/lib/ui/repeat";
import { toUiError, type UiState } from "@/lib/ui/run";
import { saveOps } from "./settings/save";

const Input = z.object({
  recordId: z.string().uuid(), rrule: z.string().refine((v) => REPEATS.some(([r]) => r === v)),
  first: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/), days: z.number().int().min(0).max(365), board: z.string().max(100).optional(),
}).strict();

export async function repeatBoardsAction(recordId: string): Promise<UiState<Array<{ id: string; label: string }>>> {
  const actor = await requirePageActor();
  if (!z.string().uuid().safeParse(recordId).success) return { error: "That request wasn't understood." };
  try {
    const { board } = await recordOf(actor, recordId);
    const { model } = await describeConfiguration(actor);
    const boards = model.boards.filter((b) => !b.archived).map((b) => ({ id: b.key, label: b.name }));
    return { ok: true, data: boards.sort((a, b) => Number(b.id === board) - Number(a.id === board)) };
  } catch (e) { return toUiError(e); }
}

/** One recurrence rule, saved as a change set: applied when this person may approve it, else sent for approval. */
export async function repeatAction(input: unknown): Promise<UiState<string>> {
  const actor = await requirePageActor();
  const p = Input.safeParse(input);
  if (!p.success) return { error: "Pick how often, and the first date." };
  try {
    const { title, displayId, board } = await recordOf(actor, p.data.recordId);
    const { model } = await describeConfiguration(actor);
    const home = model.boards.find((b) => b.key === board);
    const to = model.boards.find((b) => b.key === (p.data.board ?? board) && !b.archived);
    const type = to && model.types.find((t) => t.key === to.objectType);
    if (!home || !to || !type) return { error: "Pick a board you can open." };
    const fields = type.fields.filter((f) => !f.archived);
    const due = fields.find((f) => f.type === "date" || f.type === "datetime");
    const homeType = model.types.find((t) => t.key === home.objectType);
    const link = to.key === home.key ? undefined : fields.find((f) => f.type === "link" && f.options.targetObjectTypeId === homeType?.id);
    return { ok: true, data: (await saveOps(actor, [{
      op: "create_recurrence_rule", key: `repeat_${newId().replace(/-/g, "").slice(-12)}`,
      definition: {
        board: home.key, name: `${displayId} ${title}`.slice(0, 120), rrule: p.data.rrule, dtstart: p.data.first,
        lead: { amount: p.data.days, unit: "days" }, sourceRecordId: p.data.recordId,
        create: { board: to.key, title: "{source} {date}", ...(due ? { dueField: due.key } : {}), ...(link ? { linkField: link.key } : {}) },
      },
    }], `Repeat ${displayId}`)).notice };
  } catch (e) { return toUiError(e); }
}

async function recordOf(actor: Awaited<ReturnType<typeof requirePageActor>>, id: string) {
  const { record, board } = await withReadSnapshot((tx) => getRecord(tx, actor, id));
  return { title: record.title, displayId: record.displayId, board: board.key };
}
