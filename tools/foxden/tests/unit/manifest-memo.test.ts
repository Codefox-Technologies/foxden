/**
 * The bug this file prevents: a memoised manifest mutated by one caller and
 * observed by the next. `loadManifest()`/`catalog()` are memoised, so every
 * caller shares one object; without the deep-freeze, `foxden list` scribbling
 * on an entry would change what `foxden init` reads three commands later — a
 * bug reproducible only in a particular order. Pinned here: the memo (same
 * identity) and the guard rail (the write throws instead of landing).
 */
import { describe, expect, test } from "bun:test";
import { canonicalProductId, catalog } from "../../src/catalog.ts";
import { loadManifest, MANIFEST_IDS } from "../../src/manifest/load.ts";

describe("loadManifest is memoised", () => {
  test.each(MANIFEST_IDS.map((id) => [id] as const))("%s returns one shared object", (id) => {
    expect(loadManifest(id)).toBe(loadManifest(id));
  });

  test("a caller cannot mutate what the next caller reads", () => {
    const mine = loadManifest("recall");
    const before = mine.name;
    expect(() => {
      (mine as { name: string }).name = "SCRIBBLED";
    }).toThrow(TypeError);
    expect(loadManifest("recall").name).toBe(before);
  });

  test("the freeze is deep — nested objects and arrays are guarded too", () => {
    const m = loadManifest("fennec");
    expect(() => {
      (m.sizing as { headroomGb: number }).headroomGb = 999;
    }).toThrow(TypeError);
    expect(() => {
      (m.sizing.tiers as unknown as unknown[]).push({});
    }).toThrow(TypeError);
    expect(() => {
      (m.stack.composeFiles as unknown as string[]).push("x.yml");
    }).toThrow(TypeError);
  });

  test("the error path is not memoised away — an unknown id throws every time", () => {
    for (let i = 0; i < 2; i++) {
      expect(() => loadManifest("frobnicate")).toThrow(/no manifest for product "frobnicate"/);
    }
  });
});

describe("catalog is memoised", () => {
  test("returns one shared array", () => {
    expect(catalog()).toBe(catalog());
  });

  test("the array itself cannot be reordered under another caller", () => {
    const order = catalog().map((e) => e.id);
    expect(() => {
      catalog().sort((a, b) => a.id.localeCompare(b.id));
    }).toThrow(TypeError);
    expect(catalog().map((e) => e.id)).toEqual(order);
  });

  test("an entry cannot be edited by one caller and read by the next", () => {
    const entry = catalog()[0]!;
    const before = entry.summary;
    expect(() => {
      (entry as { summary: string }).summary = "SCRIBBLED";
    }).toThrow(TypeError);
    expect(catalog()[0]!.summary).toBe(before);
  });

  test("resolution does not depend on whether catalog() was called first", () => {
    // If `catalog()` and `productAliases()` disagreed on who builds first, the
    // answer would depend on which command ran earlier in the process.
    expect(canonicalProductId("arctic")).toBe("recall");
    catalog();
    expect(canonicalProductId("arctic")).toBe("recall");
    expect(canonicalProductId("Admin")).toBe("management");
  });
});
