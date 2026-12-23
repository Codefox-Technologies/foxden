// @vitest-environment jsdom
import { act, startTransition, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import type { FieldDef, ObjectTypeDef, RecordRow } from "@/lib/core/types";
import type { CardFieldProps } from "./CardField";
import { KanbanView, type KanbanNav } from "./KanbanView";

let commit: CardFieldProps["onCommit"];
vi.mock("@/lib/ui/live", () => ({ useLive: () => {} }));
vi.mock("@/lib/ui/presence", () => ({ useDraggedBy: () => null, usePresenceSlot: () => {} }));
vi.mock("./CardField", () => ({ CARD_ACTS: "button", CardField: (p: CardFieldProps) => { commit = p.onCommit; return null; } }));

const status = { id: "f1", key: "status", name: "Status", type: "status", options: {} } as unknown as FieldDef;
const due = { id: "f2", key: "due", name: "Due", type: "date", options: {} } as unknown as FieldDef;
const stage = { id: "s1", key: "todo", label: "To do", colour: "blue" };
const defs = { id: "t", key: "task", name: "Task", fields: [status, due], stages: new Map([["f1", [stage]]]), settings: {} } as unknown as ObjectTypeDef;
const row = (n: number) => ({ id: `r${n}`, displayId: `T-${n}`, number: n, title: `Row ${n}`, version: 1, values: { status: "todo", due: "2027-01-01" } }) as unknown as RecordRow;
const columns = [{ stage, count: 2, rows: [row(1), row(2)], nextCursor: null }] as never;

/** The table's loop (../table/selection.test.tsx), on a kanban: a card's date set while an earlier write to the cards waits. */
test("a card edited while an earlier edit waits does not set the board rendering without end", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const errors: string[] = [];
  const spy = vi.spyOn(console, "error").mockImplementation((...a) => { errors.push(String(a[0])); });
  let nav: KanbanNav | null = null;
  let renders = 0;
  function Board() {
    const [walk, setWalk] = useState<KanbanNav | null>(null);
    if (++renders > 100) throw new Error("rendering without end");
    nav = walk;
    const fields = useMemo(() => ["due"], []);
    return <KanbanView defs={defs} field={status} columns={columns} cardFields={fields} people={[]} teams={[]} canEdit onOpen={() => {}}
      move={async () => ({ ok: true })} save={() => new Promise(() => {})} onNav={setWalk} />;
  }
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root.render(<Board />));
  renders = 0;
  let finish!: () => void;
  await act(async () => {
    startTransition(async () => {
      commit!("r1", "due", "2027-02-01");
      await new Promise<void>((done) => { finish = done; });
    });
    commit!("r2", "due", "2027-03-01");
  });
  expect(renders).toBeLessThan(10);
  expect(errors).toEqual([]);
  expect(nav!.order).toEqual(["r1", "r2"]);
  await act(async () => finish());
  await act(async () => root.unmount());
  spy.mockRestore();
});
