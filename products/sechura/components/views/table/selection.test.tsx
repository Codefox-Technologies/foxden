// @vitest-environment jsdom
import { act, startTransition, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { useRowSelection, type RowSelection } from "./selection";

type Row = { id: string; due: string };
let errors: string[];
let renders: number;
let selection: RowSelection;
let setRows: (fn: (rows: Row[]) => Row[]) => void;

function Board() {
  const [rows, set] = useState<Row[]>([{ id: "a", due: "2027-01-01" }, { id: "b", due: "2027-01-02" }, { id: "c", due: "2027-01-03" }]);
  const loaded = useMemo(() => new Map(rows.map((r) => [r.id, ""])), [rows]);
  // A render is cut off well past what any change here needs, so the loop fails the test rather than hanging it.
  if (++renders > 100) throw new Error("rendering without end");
  setRows = set;
  selection = useRowSelection({ resetKey: "view", total: rows.length, groupCount: () => 0, loaded });
  return <p>{rows.map((r) => r.due).join()}</p>;
}

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  errors = [];
  renders = 0;
  vi.spyOn(console, "error").mockImplementation((...a) => { errors.push(String(a[0])); });
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root.render(<Board />));
  return async () => { await act(async () => root.unmount()); };
});
afterEach(() => { vi.restoreAllMocks(); });

/**
 * While a write to the rows waits behind another update, React plays it again on every render and each one
 * hands over a new array of the same rows. Answering every new array with an update renders the board again
 * without end.
 */
test.each([["nothing ticked", false], ["a row ticked", true]])("a write played again on each render settles, with %s", async (_, ticked) => {
  if (ticked) await act(async () => selection.toggle("b", ["a", "b", "c"], false));
  renders = 0;
  let finish!: () => void;
  await act(async () => {
    startTransition(async () => {
      setRows((rows) => rows.map((r) => ({ ...r })));
      await new Promise<void>((done) => { finish = done; });
    });
    setRows((rows) => rows.map((r) => (r.id === "b" ? { ...r, due: "2027-02-01" } : { ...r })));
  });
  expect(renders).toBeLessThan(10);
  expect(errors).toEqual([]);
  expect(selection.count).toBe(ticked ? 1 : 0);
  await act(async () => finish());
});

test("a ticked row that leaves the rows drops out, and the others stay ticked", async () => {
  await act(async () => selection.toggle("a", ["a", "b", "c"], false));
  await act(async () => selection.toggle("b", ["a", "b", "c"], false));
  await act(async () => setRows((rows) => rows.filter((r) => r.id !== "a")));
  expect(selection.value).toEqual({ ids: ["b"] });
});
