/**
 * The tests that keep `foxden self-update` from downloading a wrong-arch
 * binary. `pickPlatform` is now structured so the refusal names what would
 * need to change (unsupported OS, unsupported arch, or musl-linked Linux).
 */
import { describe, expect, test } from "bun:test";
import { pickPlatform } from "../../src/commands/self-update.ts";
import { FakeRunner } from "../support/fake-runner.ts";
import { failed as fail, ok } from "../support/ops-box.ts";

function stub(os: string, arch: string, ldd?: { code: number; stdout?: string; stderr?: string }) {
  return new FakeRunner([
    { match: (a) => a[0] === "uname" && a[1] === "-s", result: ok(`${os}\n`) },
    { match: (a) => a[0] === "uname" && a[1] === "-m", result: ok(`${arch}\n`) },
    ...(ldd
      ? [
          {
            match: (a: string[]) => a[0] === "ldd" && a[1] === "--version",
            result: { code: ldd.code, stdout: ldd.stdout ?? "", stderr: ldd.stderr ?? "" },
          },
        ]
      : []),
  ]);
}

describe("pickPlatform — the certified matrix", () => {
  test("Linux/x86_64 (glibc) → foxden-linux-x64", async () => {
    const r = await pickPlatform(stub("Linux", "x86_64", { code: 0, stdout: "ldd (GNU libc) 2.35" }), "linux", "x64");
    expect(r).toEqual({ ok: true, asset: "foxden-linux-x64" });
  });
  test("Linux/aarch64 (glibc) → foxden-linux-arm64", async () => {
    const r = await pickPlatform(stub("Linux", "aarch64", { code: 0, stdout: "ldd (GNU libc) 2.35" }), "linux", "x64");
    expect(r).toEqual({ ok: true, asset: "foxden-linux-arm64" });
  });
  test("Darwin/arm64 → foxden-darwin-arm64 (no ldd probe on darwin)", async () => {
    const r = await pickPlatform(stub("Darwin", "arm64"), "linux", "x64");
    expect(r).toEqual({ ok: true, asset: "foxden-darwin-arm64" });
  });
  test("Darwin/x86_64 → foxden-darwin-x64", async () => {
    const r = await pickPlatform(stub("Darwin", "x86_64"), "linux", "x64");
    expect(r).toEqual({ ok: true, asset: "foxden-darwin-x64" });
  });
});

describe("pickPlatform — refusals name what would need to change", () => {
  test("Linux musl (Alpine) is refused — released Linux binaries are glibc", async () => {
    const r = await pickPlatform(stub("Linux", "x86_64", { code: 0, stdout: "musl libc (x86_64)\nVersion 1.2.4" }), "linux", "x64");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/musl.*glibc/);
  });
  test("unsupported OS is refused explicitly (FreeBSD)", async () => {
    const r = await pickPlatform(stub("FreeBSD", "x86_64"), "linux", "x64");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/OS.*FreeBSD/);
  });
  test("unsupported arch is refused explicitly (riscv64) — no exec-format surprise", async () => {
    const r = await pickPlatform(stub("Linux", "riscv64", { code: 0, stdout: "ldd (GNU libc) 2.35" }), "linux", "x64");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/CPU arch.*riscv64/);
  });
  test("armv7l on Linux is refused — the release asset would 404", async () => {
    const r = await pickPlatform(stub("Linux", "armv7l", { code: 0, stdout: "ldd (GNU libc) 2.35" }), "linux", "x64");
    expect(r.ok).toBe(false);
  });
});
