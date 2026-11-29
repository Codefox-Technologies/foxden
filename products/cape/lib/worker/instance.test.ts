import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { hostPidNamespace, parseInstanceIdentity, pidIdentity, processInstanceTerminated } from "./instance";

// Review F2 C1: engines now prove themselves with a database witness (instance.int.test.ts); the kernel proof stays for
// lease rows written before it (the spike's), and is only ever trusted in the host's PID namespace.
// Linux-only: the kernel proof reads /proc and /etc/machine-id, which a Mac does not have. The verify run before a deploy covers it, on Linux.
describe.skipIf(process.platform !== "linux")("FX-3 kernel process-instance proof (identities made before the witness)", () => {
  it("does not mistake its living process for a stopped instance", async () => {
    const id = await pidIdentity();
    expect(parseInstanceIdentity(id).pid).toBe(process.pid);
    expect(await processInstanceTerminated(id)).toBe(false);
  });
  it("refuses bare PIDs, malformed identities and an unknown machine", async () => {
    expect(() => parseInstanceIdentity(String(process.pid))).toThrow();
    expect(await processInstanceTerminated("{}")).toBe(false);
    const id = parseInstanceIdentity(await pidIdentity());
    expect(await processInstanceTerminated(JSON.stringify({ ...id, machine: "other-machine" }))).toBe(false);
  });
  it("proves a terminated child using PID plus its kernel start time", async () => {
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
    const exited = once(child, "exit");
    try {
      await once(child, "spawn");
      const stat = await readFile(`/proc/${child.pid}/stat`, "utf8");
      const id = JSON.stringify({ ...parseInstanceIdentity(await pidIdentity()), pid: child.pid,
        start: stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19] });
      expect(await processInstanceTerminated(id)).toBe(false);
      child.kill("SIGTERM"); await exited;
      expect(await processInstanceTerminated(id)).toBe(true);
    } finally { if (child.exitCode === null && child.signalCode === null) { child.kill("SIGKILL"); await exited; } }
  });
});

describe("stage 11 P1b: the stop proof only counts in the host's PID namespace", () => {
  // The initial PID namespace's inode is fixed by the kernel (PROC_PID_INIT_INO, 0xEFFFFFFC). A container without
  // `pid: host` sees its own processes only: an engine in ANOTHER container is absent from its /proc, and the proof
  // would call a live engine stopped.
  it("accepts the host's namespace and refuses any other", () => {
    expect(hostPidNamespace("pid:[4026531836]")).toBe(true);
    expect(hostPidNamespace("pid:[4026535837]")).toBe(false);
    expect(hostPidNamespace("")).toBe(false);
  });
  // Linux-only: there is no /proc/self/ns/pid on a Mac, so no identity is made. The verify run before a deploy covers it, on Linux.
  it.skipIf(process.platform !== "linux")("this test process runs in the host's namespace, and its identity says so by being made at all", async () => {
    await expect(pidIdentity()).resolves.toContain(`"pid":${process.pid}`);
  });
});
