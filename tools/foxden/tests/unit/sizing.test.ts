/**
 * The co-tenancy sizing engine — the PRD's verbatim law: REFUSE below the
 * sizing floor, WARN inside the headroom band, PROCEED above; co-tenancy sums
 * tiers across selected products against the one box.
 */
import { describe, expect, test } from "bun:test";
import { loadManifest } from "../../src/manifest/load.ts";
import {
  assessProduct,
  assessSelection,
  fitLabel,
  type BoxResources,
} from "../../src/sizing/engine.ts";

const recall = loadManifest("recall"); // tiers: baseline 2/4/40, fleet 6/8/60; headroom 1.0
const fennec = loadManifest("fennec"); // baseline 2/4/40
const management = loadManifest("management"); // baseline 2/4/20
const pampas = loadManifest("pampas"); // baseline 2/4/40

const box = (vcpu: number | null, ramGb: number | null, freeDiskGb: number | null): BoxResources => ({
  vcpu,
  ramGb,
  freeDiskGb,
});

describe("assessProduct — one product against a box", () => {
  test("PROCEED above the floor with headroom to spare", () => {
    const a = assessProduct(fennec, box(4, 8, 80));
    expect(a.verdict).toBe("fit");
    expect(a.tier.id).toBe("baseline");
  });

  test("REFUSE below the floor — the stack cannot start", () => {
    const a = assessProduct(fennec, box(1, 2, 10));
    expect(a.verdict).toBe("refuse");
    // RAM short in nominal GB — the size a server is sold by: 2 GB measured is a ~2.2 GB server.
    expect(a.shortfall).toEqual({ vcpu: 1, ramGb: expect.closeTo(4 - 2 / 0.92, 5), diskGb: 30 });
  });

  test("a 4 GB server is a 4 GB server: the 3.7 GB `free` reports fits a 4 GB floor, 3.5 does not", () => {
    expect(assessProduct(fennec, box(2, 3.7, 80)).verdict).toBe("fit");
    expect(assessProduct(fennec, box(2, 3.5, 80)).verdict).toBe("refuse");
  });

  test("the kernel's share is allowed once per box, not once per product", () => {
    // A 20 GB server (19.2 measured) seats five 4 GB products; it would not if each product were judged short.
    const five = [fennec, management, pampas, loadManifest("corsac"), loadManifest("communications")];
    expect(assessSelection(five, box(10, 19.2, 300)).verdict).not.toBe("refuse");
    expect(assessSelection(five, box(10, 17, 300)).verdict).toBe("refuse");
  });

  test("REFUSE when only the disk is short, with a zero-clamped shortfall", () => {
    const a = assessProduct(fennec, box(8, 16, 30));
    expect(a.verdict).toBe("refuse");
    expect(a.shortfall).toEqual({ vcpu: 0, ramGb: 0, diskGb: 10 });
  });

  test("WARN inside the headroom band (manifest sizing.headroomGb)", () => {
    // Floor disk 40, headroom 1.0: 40.5 free leaves 0.5 GB above the floor.
    const a = assessProduct(fennec, box(4, 8, 40.5));
    expect(a.verdict).toBe("headroom-warn");
    expect(a.diskLeftGb).toBeCloseTo(0.5);
  });

  test("exactly the floor is inside the band, not a refusal", () => {
    const a = assessProduct(fennec, box(2, 4, 40));
    expect(a.verdict).toBe("headroom-warn");
    expect(a.diskLeftGb).toBe(0);
  });

  test("exactly floor + headroom is a clean fit", () => {
    expect(assessProduct(fennec, box(2, 4, 41)).verdict).toBe("fit");
  });

  test("a bigger box claims recall's larger tier", () => {
    const a = assessProduct(recall, box(8, 10, 80));
    expect(a.tier.id).toBe("fleet");
    expect(a.verdict).toBe("fit");
  });

  test("an unknown box (null facts) declines to judge: fit at the floor tier", () => {
    const a = assessProduct(recall, box(null, null, null));
    expect(a.verdict).toBe("fit");
    expect(a.tier.id).toBe("baseline");
  });
});

describe("assessSelection — co-tenancy sums tiers against the box", () => {
  test("totals are the sum of every claimed tier", () => {
    const s = assessSelection([fennec, management, pampas], box(8, 16, 200));
    expect(s.totals).toEqual({ vcpu: 6, ramGb: 12, diskGb: 100 });
    expect(s.verdict).toBe("fit");
    expect(s.products.map((p) => p.verdict)).toEqual(["fit", "fit", "fit"]);
  });

  test("a box that fits each product alone can still refuse the pair", () => {
    // 3 vCPU / 6 GB / 50 GB fits fennec alone AND management alone, but not both.
    expect(assessProduct(fennec, box(3, 6, 50)).verdict).toBe("fit");
    expect(assessProduct(management, box(3, 6, 50)).verdict).toBe("fit");

    const s = assessSelection([fennec, management], box(3, 6, 50));
    expect(s.products[0]!.verdict).toBe("fit");
    expect(s.products[1]!.verdict).toBe("refuse");
    expect(s.verdict).toBe("refuse");
  });

  test("the second product is judged against what the first left over", () => {
    const s = assessSelection([fennec, management], box(4, 8, 61));
    // fennec claims 2/4/40; management sees 2/4/21 — floor 2/4/20, 1 GB left = fit (headroom 1.0).
    expect(s.products[1]!.verdict).toBe("fit");

    const tight = assessSelection([fennec, management], box(4, 8, 60.5));
    expect(tight.products[1]!.verdict).toBe("headroom-warn");
    expect(tight.products[1]!.diskLeftGb).toBeCloseTo(0.5);
  });

  test("a refused product still claims its floor so later products are judged honestly", () => {
    const s = assessSelection([fennec, management, pampas], box(4, 8, 65));
    // fennec 40 → management sees 25 (fit, 5 left) → pampas sees 5 (refuse).
    expect(s.products.map((p) => p.verdict)).toEqual(["fit", "fit", "refuse"]);
    expect(s.totals.diskGb).toBe(100);
    expect(s.verdict).toBe("refuse");
  });

  test("verdict is the worst across the selection: warn beats fit", () => {
    const s = assessSelection([fennec, management], box(4, 8, 60.5));
    expect(s.verdict).toBe("headroom-warn");
  });

  test("recall on a fleet box co-tenants at the fleet tier in the arithmetic", () => {
    const s = assessSelection([recall], box(8, 10, 80));
    expect(s.totals).toEqual({ vcpu: 6, ramGb: 8, diskGb: 60 });
  });
});

describe("fitLabel — the catalog row's honest phrase", () => {
  test("fit", () => {
    expect(fitLabel(assessProduct(fennec, box(8, 16, 200)))).toBe("✓ fits");
  });
  test("headroom-warn names the GB left", () => {
    expect(fitLabel(assessProduct(fennec, box(4, 8, 40.5)))).toBe("⚠ fits (0.5 GB headroom)");
  });
  test("refuse names exactly what is missing", () => {
    expect(fitLabel(assessProduct(fennec, box(1, 4, 30)))).toBe("✗ needs 1 more vCPU, 10 more GB disk");
  });
});
