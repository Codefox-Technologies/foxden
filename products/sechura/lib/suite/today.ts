import type { TodayAsk, TodayEntry, TodayTick, TodayTicked } from "@codefox/shared/contracts/today.ts";
import { recipient } from "@/lib/core/inbox/suite";
import { myWorkItems } from "@/lib/core/mywork/my-work";
import { tickMine } from "@/lib/core/mywork/tick";
import { isDomainError } from "@/lib/core/errors";
import { withCommandTx, withReadSnapshot } from "@/lib/db/tx";
import { isUuid } from "@/lib/ids";

/** Overdue included. The read Home uses, so only records they may open. */
export function workToday({ user, day }: TodayAsk): Promise<{ items: TodayEntry[] }> {
  return withReadSnapshot(async (tx) => {
    const actor = await recipient(tx, user);
    if (!actor) return { items: [] };
    const { items } = await myWorkItems(tx, actor, { dueBy: day.date });
    return { items: items.map((i) => ({
      id: i.recordId, kind: "task", title: i.title.trim() || i.displayId, detail: [i.boardName ?? i.typeName, i.stage?.label].filter(Boolean).join(" · "),
      at: null, due: i.due, href: `/records/${i.recordId}`,
      ...(i.tick ? { can: ["done"] } : {}),
    })) };
  });
}

/**
 * A tick answers `<record>@<the stage it left>`, which is what taking it back is asked with. Work shares no item with
 * another product, so a name (`of`) finds nothing here.
 */
export async function tickWork(tick: TodayTick): Promise<TodayTicked | null> {
  if (!("id" in tick)) return { changed: [] };
  const [recordId = "", back] = tick.id.split("@");
  if (!isUuid(recordId)) return null;
  try {
    return await withCommandTx(async (tx) => {
      const actor = await recipient(tx, tick.user, true);
      if (!actor) return null;
      const left = await tickMine({ tx, actor, cause: "command" }, { recordId, done: tick.done, back });
      return { changed: left ? [`${recordId}@${left}`] : [] };
    });
  } catch (e) {
    // Not theirs, not allowed on that board, or a rule of the stage: it stays where it was.
    if (isDomainError(e)) return null;
    throw e;
  }
}
