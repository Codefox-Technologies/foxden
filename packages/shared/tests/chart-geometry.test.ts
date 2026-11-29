import { describe, expect, it } from "vitest";
import {
  barFraction,
  chartCeiling,
  funnelShape,
  gaugeArc,
  monthKey,
  monthRange,
  niceTicks,
  sparkShape,
  stackShape,
  trendShape,
} from "../src/charts/geometry";

/**
 * The charts are SVG a person reads at a glance, so the failure mode is not a
 * crash — it is a bar that is subtly the wrong length and nobody notices for a
 * quarter. These are the cases where that happens: nothing, one thing,
 * everything the same, and the empty instance on its first day.
 */

describe("barFraction", () => {
  it("scales against the max it is given, not its own value", () => {
    expect(barFraction(50, 200)).toBe(0.25);
    expect(barFraction(200, 200)).toBe(1);
  });
});

describe("sparkShape", () => {
  it("puts the highest point at the top and the lowest at the bottom", () => {
    const { line } = sparkShape([0, 10], 28, 2);
    expect(line).toBe("M0 26 L100 2");
  });
});

describe("funnelShape", () => {
  const rungs = funnelShape([100, 50, 10]);

  it("gives the widest rung the full width and the rest their share", () => {
    expect(rungs[0]!.width).toBe(1);
    expect(rungs[1]!.width).toBe(0.5);
    expect(rungs[2]!.width).toBe(0.1);
  });

  it("has nothing to draw with no stages", () => {
    expect(funnelShape([])).toEqual([]);
  });
});

describe("gaugeArc", () => {
  it("stays drawn at a full half circle instead of collapsing to a point", () => {
    const full = gaugeArc(100).path;
    expect(full).toContain("92.01");
  });

  it("clamps an over-attained target rather than sweeping past the arc", () => {
    expect(gaugeArc(140).path).toBe(gaugeArc(100).path);
    expect(gaugeArc(-20).path).toBe(gaugeArc(0).path);
  });
});

describe("niceTicks", () => {
  it("rules the chart at numbers a person would have picked", () => {
    expect(niceTicks(473_000)).toEqual([0, 200_000, 400_000, 600_000]);
    expect(niceTicks(80)).toEqual([0, 20, 40, 60, 80]);
  });

  it("gives an empty chart one line rather than an infinite loop", () => {
    expect(niceTicks(0)).toEqual([0]);
    expect(niceTicks(Number.NaN)).toEqual([0]);
    expect(chartCeiling(0)).toBe(0);
  });
});

describe("stackShape", () => {
  it("splits a stack into fractions that sum to exactly 1", () => {
    for (const values of [[1, 1, 1], [38, 12, 50], [7], [1, 2, 3, 4, 5, 6, 7]]) {
      const total = stackShape(values).reduce((a, s) => a + s.fraction, 0);
      expect(total).toBeCloseTo(1, 10);
    }
  });

  it("draws an empty rail rather than dividing by zero", () => {
    expect(stackShape([0, 0]).every((s) => s.fraction === 0 && s.offset === 0)).toBe(true);
    expect(stackShape([]).length).toBe(0);
  });
});

describe("niceTicks integer mode", () => {
  it("never steps by a fraction when the axis counts things", () => {
    for (const max of [1, 2, 3, 5, 7]) {
      const ticks = niceTicks(max, 4, true);
      expect(ticks.every((t) => Number.isInteger(t))).toBe(true);
      // And no two gridlines may carry the same label.
      expect(new Set(ticks).size).toBe(ticks.length);
    }
  });
});

describe("trendShape", () => {
  it("sits on zero rather than on the smallest reading", () => {
    // The difference from sparkShape: 90 → 95 is a small rise, not a climb
    // from the floor to the ceiling.
    const { points } = trendShape([90, 95], 100, 100);
    expect(points[0]!.y).toBe(10);
    expect(points[1]!.y).toBe(5);
  });

  it("draws a flat run along the floor rather than dividing by a zero ceiling", () => {
    const { points, line } = trendShape([0, 0, 0], 0, 100);
    expect(points.every((p) => p.y === 100)).toBe(true);
    expect(line).not.toContain("NaN");
  });

  it("has nothing to draw with no readings at all", () => {
    expect(trendShape([], 10, 100)).toEqual({ points: [], line: "", area: "" });
  });
});

describe("monthKey / monthRange / monthLabel", () => {
  it("reads a calendar date held at UTC midnight as the month it names", () => {
    // The anchor `monthRange` steps through. The month an instant falls in is
    // the business calendar's, and that is `businessMonth`, not this.
    expect(monthKey(new Date("2026-03-31T00:00:00Z"))).toBe("2026-03");
    expect(monthKey(new Date("2026-12-01T00:00:00Z"))).toBe("2026-12");
  });

  it("is no months for an inverted or malformed range", () => {
    expect(monthRange("2026-08", "2026-07")).toEqual([]);
    expect(monthRange("not-a-month", "2026-07")).toEqual([]);
  });
});
