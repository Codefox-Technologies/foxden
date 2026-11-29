import { describe, expect, it } from "vitest";
import { routeChannels, sideGain } from "./recording-audio";

function side() {
  const links: [string, number][] = [];
  return { links, disconnect: () => { links.length = 0; }, connect: (node: string, _out: number, input: number) => { links.push([node, input]); } };
}

describe("routeChannels", () => {
  it("plays both sides in both ears, and a solo side in both ears", () => {
    const sides: [ReturnType<typeof side>, ReturnType<typeof side>] = [side(), side()];
    routeChannels(sides, "merger", "both");
    expect(sides[0].links).toEqual([["merger", 0], ["merger", 1]]);
    expect(sides[1].links).toEqual([["merger", 0], ["merger", 1]]);
    routeChannels(sides, "merger", "customer");
    expect(sides[0].links).toEqual([["merger", 0], ["merger", 1]]);
    expect(sides[1].links).toEqual([]);
    routeChannels(sides, "merger", "heard");
    expect(sides[0].links).toEqual([]);
    expect(sides[1].links).toEqual([["merger", 0], ["merger", 1]]);
  });
});

describe("sideGain", () => {
  it("lifts a quiet side towards -6 dBFS peaks, at most ×4, and never turns a side down", () => {
    expect(sideGain(new Float32Array([0, 0.25, 0.25, 0.01]))).toBeCloseTo(2);
    expect(sideGain(new Float32Array([0.05, 0.05]))).toBe(4);
    expect(sideGain(new Float32Array([0.9, 0.8]))).toBe(1);
    expect(sideGain(new Float32Array([0, 0.01]))).toBe(1);
    expect(sideGain(undefined)).toBe(1);
  });
});
