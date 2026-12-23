import type { MyWorkGroup, MyWorkItem } from "@/lib/core/mywork/my-work";
import type { WorkRow } from "@/components/home/WorkGroups";

export const WORK_PAGE = 50;

const row = (i: MyWorkItem): WorkRow => ({
  recordId: i.recordId, displayId: i.displayId, title: i.title, typeId: i.typeId, typeName: i.typeName, boardId: i.boardId, boardName: i.boardName,
  due: i.due, dueFieldName: i.dueFieldName, stage: i.stage, via: i.via, tick: !!i.tick && !i.done,
});

export function workPage(groups: MyWorkGroup[], query: string, key?: string, offset = 0) {
  const term = query.trim().toLowerCase();
  const start = Number.isSafeInteger(offset) && offset > 0 ? offset : 0;
  return groups.flatMap((g) => {
    if (key !== undefined && key !== g.key) return [];
    const items = term ? g.items.filter((i) => `${i.title} ${i.displayId} ${i.boardName ?? ""}`.toLowerCase().includes(term)) : g.items;
    return items.length ? [{ key: g.key, label: g.label, total: items.length, items: items.slice(start, start + WORK_PAGE).map(row) }] : [];
  });
}
