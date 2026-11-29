/**
 * `adapters/compose.ts` — the one place the leading argv is chosen. The
 * argv-arrays rule means callers never build a shell string; that rule holds
 * only if this adapter picks the right leading argv for every runtime we
 * claim to support.
 */
import { describe, expect, test } from "bun:test";
import { composeArgv, resolveCompose } from "../../src/adapters/compose.ts";
import type { HostFacts } from "../../src/adapters/host-facts.ts";

function runtime(engine: "docker" | "podman" | "none", kind: "plugin" | "standalone" | "podman-compose" | "none") {
  return { engine, version: engine === "none" ? null : `${engine} 1.0`, compose: { present: kind !== "none", kind } };
}

describe("resolveCompose — one argv per (engine, kind) row", () => {
  test("docker + plugin → ['docker', 'compose']", () => {
    const r = resolveCompose(runtime("docker", "plugin"));
    expect(r).toEqual({ ok: true, argv: ["docker", "compose"], kind: "plugin" });
  });
  test("docker + standalone → ['docker-compose']", () => {
    const r = resolveCompose(runtime("docker", "standalone"));
    expect(r).toEqual({ ok: true, argv: ["docker-compose"], kind: "standalone" });
  });
  test("podman + podman-compose → ['podman-compose']", () => {
    const r = resolveCompose(runtime("podman", "podman-compose"));
    expect(r).toEqual({ ok: true, argv: ["podman-compose"], kind: "podman-compose" });
  });
  test("podman + plugin → ['podman', 'compose']", () => {
    const r = resolveCompose(runtime("podman", "plugin"));
    expect(r).toEqual({ ok: true, argv: ["podman", "compose"], kind: "plugin" });
  });
  test("engine present but no compose → refusal names what to install", () => {
    const r = resolveCompose(runtime("docker", "none"));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/docker.*compose/);
  });
  test("no engine at all → refusal is about the runtime, not compose", () => {
    const r = resolveCompose(runtime("none", "none"));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/container runtime/);
  });
});

describe("composeArgv — convenience over the full HostFacts", () => {
  test("threads through to resolveCompose on the same runtime", () => {
    const facts = { containerRuntime: runtime("docker", "plugin") } as unknown as HostFacts;
    const r = composeArgv(facts);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.argv).toEqual(["docker", "compose"]);
  });
});
