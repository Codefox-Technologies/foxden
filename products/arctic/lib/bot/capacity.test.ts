import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { BOT_COST, CAPACITY_BASIS, capacityAdvice, recommendBots } from "./capacity";

describe("recommendBots", () => {
  it("fits one bot on the baseline shape (2 cores, a box sold as 4 GB)", () => {
    // A nominal 4 GB box reports ~3.7 GiB to the kernel, ~3.95 GB.
    const r = recommendBots({ cpus: 2, memoryGb: 3.95 });
    expect(r.bots).toBe(1);
  });

  it("is CPU-bound on a big-memory box", () => {
    // The fleet box: 8 cores, 15 GiB.
    const r = recommendBots({ cpus: 8, memoryGb: 16.1 });
    expect(r).toMatchObject({ bots: 6, limitedBy: "cpu", byCpu: 6, byMemory: 13 });
    expect(r.reason).toMatch(/8 CPU cores.*room for 6 bots.*memory would allow 13/);
  });

  it("is memory-bound on a many-core, little-memory box", () => {
    const r = recommendBots({ cpus: 16, memoryGb: 6 });
    expect(r).toMatchObject({ bots: 3, limitedBy: "memory", byMemory: 3, byCpu: 12 });
    expect(r.reason).toMatch(/6 GB of memory.*room for 3 bots at 1 GB each; the CPU would allow 12/);
  });

  it("scales on a large box", () => {
    expect(recommendBots({ cpus: 32, memoryGb: 64 })).toMatchObject({ bots: 25, limitedBy: "cpu" });
  });

  it("gives CPU the tie", () => {
    // 5.3 cores → 4 by CPU; 6.82 GB → 4 by memory.
    expect(recommendBots({ cpus: 5.3, memoryGb: 6.82 })).toMatchObject({ bots: 4, limitedBy: "cpu" });
  });

  it("returns 0 with a memory reason below the memory floor", () => {
    const r = recommendBots({ cpus: 4, memoryGb: 2 });
    expect(r).toMatchObject({ bots: 0, limitedBy: "memory" });
    expect(r.reason).toMatch(/2 GB of memory.*about 2\.8 GB before its first bot.*not even one bot fits/);
  });

  it("returns 0 with a CPU reason below the CPU floor", () => {
    const r = recommendBots({ cpus: 1, memoryGb: 8 });
    expect(r).toMatchObject({ bots: 0, limitedBy: "cpu" });
    expect(r.reason).toMatch(/1 CPU core\. .*not even one bot fits/);
  });

  it("does not round a whole bot away on floating-point noise", () => {
    // 0.3 + 1.25 × 4 is exactly the CPU four bots need.
    expect(recommendBots({ cpus: 5.3, memoryGb: 64 }).byCpu).toBe(4);
  });

  it("treats a missing or nonsense reading as nothing, never as a crash", () => {
    expect(recommendBots({ cpus: Number.NaN, memoryGb: 8 }).bots).toBe(0);
    expect(recommendBots({ cpus: 8, memoryGb: -1 }).bots).toBe(0);
  });

  it("reads its numbers only from BOT_COST", () => {
    const cost = {
      perBot: { ramGb: 2, browserCpu: 1, sttCpu: 0 },
      base: { ramGb: { stt: 0, app: 0, db: 0, edge: 0, os: 0 }, cpu: 0 },
    } as unknown as typeof BOT_COST;
    expect(recommendBots({ cpus: 10, memoryGb: 10 }, cost)).toMatchObject({ bots: 5, limitedBy: "memory" });
  });
});

/**
 * The install floors are foxden's, not ours (tools/foxden/manifests/recall.yaml,
 * enforced by `foxden doctor`). This model must never tell an admin that a box
 * meeting a tier cannot run what that tier promises — read the floors from
 * their one source rather than restating them.
 */
describe("agrees with the manifest's sizing tiers", () => {
  const manifest = readFileSync(new URL("../../../../tools/foxden/manifests/recall.yaml", import.meta.url), "utf8");
  const tiers = [...manifest.matchAll(/- id: ([\w-]+)[^\n]*\n\s+vcpu: ([\d.]+)\n\s+ramGb: ([\d.]+)/g)].map((m) => ({
    id: m[1],
    vcpu: Number(m[2]),
    ramGb: Number(m[3]),
  }));
  // What each tier promises, in the manifest's own comments.
  const promised: Record<string, number> = { baseline: 1, personal: 2, fleet: 4, "fleet-8": 8 };

  it("finds every tier", () => {
    expect(tiers.map((t) => t.id).sort()).toEqual(["baseline", "fleet", "fleet-8", "personal"]);
  });

  for (const id of Object.keys(promised)) {
    it(`a box that just passes doctor's ${id} floor runs at least ${promised[id]}`, () => {
      const t = tiers.find((x) => x.id === id)!;
      // Doctor admits a box reporting 92% of the nominal RAM (RAM_RESERVE_ALLOWANCE
      // in tools/foxden/src/commands/doctor/checks.ts), counted in GiB.
      const reportedGb = (t.ramGb * 0.92 * 2 ** 30) / 1e9;
      expect(recommendBots({ cpus: t.vcpu, memoryGb: reportedGb }).bots).toBeGreaterThanOrEqual(promised[id]);
    });
  }
});

describe("capacityAdvice", () => {
  const rec = (bots: number, limitedBy: "cpu" | "memory" = "memory") =>
    ({ bots, limitedBy, byCpu: bots, byMemory: bots, reason: "because" }) as const;

  it("states the recommendation and the current setting", () => {
    const a = capacityAdvice(rec(4), 4);
    expect(a.summary).toBe("This server can run about 4 bots at once (limited by memory). Currently set to 4.");
    expect(a).toMatchObject({ advice: null, tone: "success", recommendedBots: 4, configuredBots: 4 });
    expect(a.basis).toBe(CAPACITY_BASIS);
  });

  it("says so plainly when the fleet is set above the box", () => {
    const a = capacityAdvice(rec(2, "cpu"), 4);
    expect(a.summary).toBe("This server can run about 2 bots at once (limited by CPU). Currently set to 4.");
    expect(a.tone).toBe("warning");
    expect(a.advice).toMatch(/set higher than this server can carry.*more than 2 meetings/);
  });

  it("uses the singular for one", () => {
    expect(capacityAdvice(rec(1), 4).summary).toMatch(/about 1 bot at once/);
    expect(capacityAdvice(rec(1), 4).advice).toMatch(/more than 1 meeting live/);
  });

  it("points at replicas when the box has room to spare", () => {
    const a = capacityAdvice(rec(6, "cpu"), 4);
    expect(a.tone).toBe("success");
    expect(a.advice).toMatch(/room for more/);
  });

  it("says the box is too small rather than 'about 0 bots'", () => {
    const a = capacityAdvice(rec(0), 1);
    expect(a.summary).toBe("This server is too small for even one bot (limited by memory). Currently set to 1.");
    expect(a.tone).toBe("warning");
    expect(a.advice).toMatch(/larger server/);
  });

  it("never claims to change anything", () => {
    expect(CAPACITY_BASIS).toMatch(/suggestion only/);
  });
});
