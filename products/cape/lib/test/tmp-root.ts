import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/**
 * One TMPDIR per run, removed at its end, because most tests never remove their `mkdtemp` directories. The path must
 * stay short: some tests listen on a Unix socket there, and a socket path is at most 103 bytes on macOS.
 */
export default function setup(): () => void {
  const outer = process.env.TMPDIR;
  const root = mkdtempSync(path.join(tmpdir(), "cape-test-"));
  process.env.TMPDIR = root;
  process.env.CAPE_TEST_TMP_ROOT = root;
  return () => {
    rmSync(root, { recursive: true, force: true });
    if (outer === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = outer;
    delete process.env.CAPE_TEST_TMP_ROOT;
  };
}
