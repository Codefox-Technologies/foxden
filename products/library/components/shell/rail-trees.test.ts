import { describe, expect, it } from "vitest";
import { afterChange, sameTree } from "@/components/shell/rail-trees";

const page = (id: string, parentId: string | null = null, title = id, spaceId = "spc_a") => ({ id, spaceId, parentId, title });

/**
 * The rail's trees after a change is saved (the layout draws again): the screen's tree as the server sent it, every
 * other one kept on screen until it is fetched again, and a tree that did not change kept as it was, so the page
 * tree's focus after a move waits for the answer the move changed.
 */
describe("the rail's trees after a change", () => {
  it("takes the screen's tree as it came and marks the others to fetch again, still drawn", () => {
    const a = [page("p1"), page("p2")];
    const b = [page("q1", null, "q1", "spc_b")];
    const held = new Map([
      ["spc_a", { pages: a, fresh: true }],
      ["spc_b", { pages: b, fresh: true }],
    ]);
    const moved = [page("p2"), page("p1")];
    const next = afterChange(held, { spaceId: "spc_a", pageId: "p1", pages: moved });
    expect(next.get("spc_a")).toEqual({ pages: moved, fresh: true });
    expect(next.get("spc_b")!.pages).toBe(b);
    expect(next.get("spc_b")!.fresh).toBe(false);
  });

  it("keeps the tree it holds when the answer draws the same one", () => {
    const a = [page("p1"), page("p2", "p1")];
    const next = afterChange(new Map([["spc_a", { pages: a, fresh: false }]]), { spaceId: "spc_a", pageId: null, pages: a.map((p) => ({ ...p })) });
    expect(next.get("spc_a")).toEqual({ pages: a, fresh: true });
    expect(next.get("spc_a")!.pages).toBe(a);
    // Another parent, another order or another title is another tree.
    expect(sameTree(a, [page("p1"), page("p2")])).toBe(false);
    expect(sameTree(a, [page("p2", "p1"), page("p1")])).toBe(false);
    expect(sameTree(a, [page("p1"), page("p2", "p1", "Renamed")])).toBe(false);
  });

  it("holds no tree for a screen in no space, nor for a space the rail draws as a row", () => {
    expect(afterChange(new Map(), { spaceId: null, pageId: null, pages: null }).size).toBe(0);
    expect(afterChange(new Map(), { spaceId: "spc_c", pageId: "p9", pages: null }).size).toBe(0);
  });
});
