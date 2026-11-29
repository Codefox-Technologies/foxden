import { describe, expect, test } from "bun:test";
import { statfsSync } from "node:fs";
import { cpus, totalmem } from "node:os";
import {
  parseDfAvailBytes,
  parseFreeTotalBytes,
  parseNproc,
  readBoxResources,
  readDiskAvailBytes,
} from "../../src/adapters/box-resources.ts";
import { gatherFacts } from "../../src/commands/doctor/facts.ts";
import { loadManifest } from "../../src/manifest/load.ts";
import { FakeFs, FakeRunner, type ScriptEntry } from "../support/fake-runner.ts";
import { initBoxScript } from "../support/init-box.ts";
import { ok } from "../support/ops-box.ts";

describe("box-resources parsers", () => {
  test("normal output", () => {
    expect(parseNproc("8\n")).toBe(8);
    expect(parseFreeTotalBytes("              total        used        free\nMem:    10737418240  1000000000  9737418240\nSwap:   0 0 0\n")).toBe(10737418240);
    expect(parseDfAvailBytes("    Avail\n69793218560\n")).toBe(69793218560);
  });

  test("empty output is unknown, never 0", () => {
    for (const blank of ["", "\n", "   \n"]) {
      expect(parseNproc(blank)).toBeNull();
      expect(parseFreeTotalBytes(blank)).toBeNull();
      expect(parseDfAvailBytes(blank)).toBeNull();
    }
    // A header with no figure under it, and a Mem: row with no columns.
    expect(parseDfAvailBytes("Avail\n")).toBeNull();
    expect(parseFreeTotalBytes("Mem:\n")).toBeNull();
  });

  test("garbage output is unknown", () => {
    expect(parseNproc("nproc: command not found")).toBeNull();
    expect(parseFreeTotalBytes("Mem: lots\n")).toBeNull();
    expect(parseFreeTotalBytes("no memory line here\n")).toBeNull();
    expect(parseDfAvailBytes("df: /opt: No such file or directory\n")).toBeNull();
    expect(parseDfAvailBytes("Avail\n-5\n")).toBeNull();
  });
});

describe("readBoxResources", () => {
  test("runs nproc, free, df in that order with the caller's options and reads all three", async () => {
    const runner = new FakeRunner([
      { match: ["nproc"], result: ok("4\n") },
      { match: ["free", "-b"], result: ok("Mem: 8589934592 1 1\n") },
      { match: ["df", "-B1", "--output=avail", "/opt"], result: ok("Avail\n42949672960\n") },
    ]);
    expect(await readBoxResources(runner, "/opt", { timeoutMs: 1234 })).toEqual({
      nproc: 4,
      ramBytes: 8589934592,
      diskAvailBytes: 42949672960,
    });
    expect(runner.calls.map((c) => c.argv[0])).toEqual(["nproc", "free", "df"]);
    expect(runner.calls.every((c) => c.timeoutMs === 1234)).toBe(true);
  });

  test("empty output, a non-zero exit and a thrown run all read as null", async () => {
    const runner = new FakeRunner([
      { match: ["nproc"], result: ok("") },
      { match: ["free", "-b"], result: { code: 127, stdout: "", stderr: "free: not found" } },
      // df unstubbed: FakeRunner throws, the way a timed-out or unreachable run does.
    ]);
    expect(await readBoxResources(runner, "/opt")).toEqual({ nproc: null, ramBytes: null, diskAvailBytes: null });
  });

  test("a failing df is null, not 0", async () => {
    const runner = new FakeRunner([{ match: (a) => a[0] === "df", result: { code: 1, stdout: "", stderr: "boom" } }]);
    expect(await readDiskAvailBytes(runner, "/opt")).toBeNull();
  });
});

describe("doctor no longer reads a silent probe as 0 (regression)", () => {
  test("empty nproc/free/df output falls back exactly as a failed command does, instead of reporting 0", async () => {
    const silent: ScriptEntry[] = ["nproc", "free", "df"].map((cmd) => ({ match: (a: string[]) => a[0] === cmd, result: ok("") }));
    const runner = new FakeRunner([...silent, ...initBoxScript()]);
    const offline = (async () => {
      throw new Error("offline");
    }) as unknown as typeof fetch;
    const facts = await gatherFacts({ runner, fs: new FakeFs(), manifest: loadManifest("recall"), installDir: "/opt/recall", fetchImpl: offline });

    // The darwin-dev fallbacks a failed probe already got: this machine's own numbers.
    const local = cpus().length;
    expect(facts.nproc).toBe(local > 0 ? local : null);
    expect(facts.ramBytes).toBe(totalmem());
    let disk: number | null;
    try {
      const s = statfsSync("/opt");
      disk = s.bavail * s.bsize;
    } catch {
      disk = null;
    }
    // Two statfs reads a moment apart, on a disk the run's own logs are being written to (check.sh sends stderr to a
    // file): a few blocks may come and go between them, so "this machine's number" is within a margin, not to the byte.
    if (disk === null) expect(facts.diskAvailBytes).toBeNull();
    else expect(Math.abs(facts.diskAvailBytes! - disk)).toBeLessThan(64 * 1024 ** 2);
    // Before, `df` printing nothing read as Number("") === 0: a full disk.
    expect(facts.diskAvailBytes).not.toBe(0);
  });
});
