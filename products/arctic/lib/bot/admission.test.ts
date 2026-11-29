import { describe, expect, it } from "vitest";
import { ADMISSION, admitsNewCall, parseHostLoad } from "./admission";

const idle = { memAvailableGb: 6, cpuPressure: 2, load1: 0.4, cpus: 6 };

describe("admitsNewCall", () => {
  it("admits a host with memory and CPU to spare", () => {
    expect(admitsNewCall(idle)).toEqual({ ok: true });
  });

  it("holds the call when free memory is under one bot's budget", () => {
    const verdict = admitsNewCall({ ...idle, memAvailableGb: 0.6 });
    expect(verdict).toEqual({ ok: false, reason: `0.6 GB of memory free, ${ADMISSION.minMemAvailableGb} GB needed` });
  });

  it("holds the call under heavy CPU pressure, and trusts pressure over the load average", () => {
    expect(admitsNewCall({ ...idle, cpuPressure: 55 })).toMatchObject({ ok: false });
    expect(admitsNewCall({ ...idle, cpuPressure: 39.9 })).toEqual({ ok: true });
    // A load average above the core count with little waiting is still room.
    expect(admitsNewCall({ ...idle, cpuPressure: 5, load1: 7 })).toEqual({ ok: true });
  });

  it("falls back to free cores where the kernel reports no pressure", () => {
    expect(admitsNewCall({ ...idle, cpuPressure: null, load1: 5.8 })).toEqual({
      ok: false,
      reason: "0.2 of 6 cores free, 0.5 needed",
    });
    expect(admitsNewCall({ ...idle, cpuPressure: null, load1: 4 })).toEqual({ ok: true });
  });

  it("routes as before when the bot reports no load (an older image)", () => {
    expect(admitsNewCall(null)).toEqual({ ok: true });
    expect(admitsNewCall({ ...idle, memAvailableGb: null, cpuPressure: null, load1: 0 })).toEqual({ ok: true });
  });
});

describe("parseHostLoad", () => {
  it("takes the bot's /health load field", () => {
    expect(parseHostLoad(idle)).toEqual(idle);
    expect(parseHostLoad({ ...idle, cpuPressure: null })).toEqual({ ...idle, cpuPressure: null });
  });

  it("reads anything else as no report", () => {
    for (const bad of [undefined, null, "busy", {}, { load1: 1 }, { load1: 1, cpus: 0 }, { load1: "1", cpus: 4 }]) {
      expect(parseHostLoad(bad), JSON.stringify(bad)).toBeNull();
    }
  });
});
