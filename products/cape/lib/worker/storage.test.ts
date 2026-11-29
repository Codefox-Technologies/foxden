import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { storageVolumeProblem, VOLUME_SENTINEL } from "./storage";

/**
 * Review F2 I6: STORAGE_DIR on a box is a bind mount of the recordings volume. Unmounted (a late mount, a bad fstab
 * line, a detach), the path is an empty directory on the root disk: recordings would land there, or fail to write,
 * and nothing would say so. The volume carries a sentinel written once at provisioning (the image's own /data carries
 * one, so a named volume starts with it); without it the engine refuses to start in production.
 */
const dirs: string[] = [];
const dir = () => { const d = mkdtempSync(join(tmpdir(), "cape-storage-")); dirs.push(d); return d; };
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

describe("review F2 I6: the recordings volume's sentinel", () => {
  it("an empty directory (the volume not mounted) is refused", async () => {
    expect(await storageVolumeProblem(dir())).toBe("storage_volume_not_mounted");
  });
  it("a missing directory is refused", async () => {
    expect(await storageVolumeProblem(join(dir(), "nope"))).toBe("storage_volume_not_mounted");
  });
  it("the sentinel present → no problem", async () => {
    const d = dir(); writeFileSync(join(d, VOLUME_SENTINEL), "");
    expect(await storageVolumeProblem(d)).toBeNull();
  });
  it("a directory the engine cannot write is refused, not found out on the first recording", async () => {
    if (process.getuid?.() === 0) return; // root writes anywhere
    const d = dir(); writeFileSync(join(d, VOLUME_SENTINEL), "");
    const { chmodSync } = await import("node:fs");
    chmodSync(d, 0o555);
    try { expect(await storageVolumeProblem(d)).toBe("storage_volume_not_writable"); } finally { chmodSync(d, 0o755); }
  });
});
