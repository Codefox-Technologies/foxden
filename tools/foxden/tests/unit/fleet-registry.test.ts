import "../support/pin-terminal.ts";
import { describe, expect, test } from "bun:test";
import { boxesServing, cohortsOf, fleetPath, parseFleet, readFleet } from "../../src/fleet/registry.ts";
import { resolveCapabilities } from "../../src/term/capabilities.ts";
import { FakeFs } from "../support/fake-runner.ts";

const caps = resolveCapabilities({ argv: [], env: {}, isTTY: false, platform: "linux" });

export const FLEET = {
  v: 1,
  boxes: [
    { id: "codefox", host: "deploy@prod-box", ring: 0, products: ["recall", "crm"] },
    { id: "zed-meet", host: "deploy@198.51.100.77", identity: "/keys/zed", ring: 1, cohort: "zed", products: ["recall"] },
    { id: "acme-1", host: "deploy@acme.example.com:2222", ring: 1, cohort: "acme", products: ["recall"] },
    { id: "zed-crm", host: "deploy@crm.zed.example", ring: 1, cohort: "zed", products: ["crm"] },
  ],
};

describe("the fleet registry", () => {
  test("parses, and keeps the file's order", () => {
    const parsed = parseFleet(JSON.stringify(FLEET));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) throw new Error(parsed.error);
    expect(parsed.fleet.boxes.map((b) => b.id)).toEqual(["codefox", "zed-meet", "acme-1", "zed-crm"]);
  });

  test("names the row that does not parse", () => {
    const bad = { v: 1, boxes: [{ id: "x", host: "deploy@host", ring: 2, products: ["recall"] }] };
    const parsed = parseFleet(JSON.stringify(bad));
    expect(parsed.ok).toBe(false);
    if (parsed.ok) throw new Error("parsed");
    expect(parsed.error).toContain("boxes.0.ring");
  });

  test("refuses non-JSON, duplicate ids, and a ring-1 box without a cohort", () => {
    expect(parseFleet("{")).toEqual({ ok: false, error: "the registry is not JSON" });
    const dup = { v: 1, boxes: [FLEET.boxes[0], FLEET.boxes[0]] };
    expect((parseFleet(JSON.stringify(dup)) as { error: string }).error).toContain('named "codefox"');
    const noCohort = { v: 1, boxes: [{ id: "x", host: "deploy@host", ring: 1, products: ["recall"] }] };
    expect((parseFleet(JSON.stringify(noCohort)) as { error: string }).error).toContain("no cohort");
  });

  test("boxesServing filters by product; cohortsOf groups ring 1 in first-appearance order", () => {
    const fleet = (parseFleet(JSON.stringify(FLEET)) as { ok: true; fleet: import("../../src/fleet/registry.ts").Fleet }).fleet;
    expect(boxesServing(fleet, "crm").map((b) => b.id)).toEqual(["codefox", "zed-crm"]);
    expect(cohortsOf(fleet.boxes).map((c) => [c.cohort, c.boxes.map((b) => b.id)])).toEqual([
      ["zed", ["zed-meet", "zed-crm"]],
      ["acme", ["acme-1"]],
    ]);
  });

  test("readFleet: the path under the config home; a missing file says where to write one", async () => {
    const env = { HOME: "/home/op" };
    expect(fleetPath(env)).toBe("/home/op/.config/foxden/fleet.json");
    expect(fleetPath({})).toBeNull();
    expect(await readFleet(new FakeFs(), {}, caps)).toMatchObject({ ok: false, error: expect.stringContaining("config home") });
    const missing = await readFleet(new FakeFs(), env, caps);
    expect(missing).toMatchObject({ ok: false, error: expect.stringContaining("/home/op/.config/foxden/fleet.json") });
    const fs = new FakeFs();
    fs.seed("/home/op/.config/foxden/fleet.json", JSON.stringify(FLEET), 0o600);
    const read = await readFleet(fs, env, caps);
    expect(read.ok).toBe(true);
    if (read.ok) expect(read.fleet.boxes).toHaveLength(4);
    fs.seed("/home/op/.config/foxden/fleet.json", "{", 0o600);
    expect(await readFleet(fs, env, caps)).toMatchObject({ ok: false, error: expect.stringContaining("not JSON") });
  });
});
