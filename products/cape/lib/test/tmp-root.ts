import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/**
 * One temporary directory per test run, removed when the run ends (vitest `globalSetup`, in both configs).
 *
 * Tests make scratch directories with `mkdtemp(path.join(tmpdir(), "cape-…"))`, and most never removed them: each run
 * left a few hundred `cape-*` directories in /tmp for good — 15,000 of them, 6 GB, on the devbox box
 * enough to fill the per-user /tmp quota and break every shell on it. Rather than a cleanup beside each of the forty
 * `mkdtemp`s (and every one added later), the run gets one root: `os.tmpdir()` reads TMPDIR, the workers and any process
 * a test starts inherit it, so everything they make lands in here, and the teardown removes this one path.
 *
 * A run that is killed outright leaves this one directory behind, not hundreds. The root adds 17 characters to every
 * path below it, which matters only to the tests that listen on a Unix socket there (a socket path is at most 103 bytes
 * on macOS, 107 on Linux): they fit under /tmp and macOS's /var/folders/…/T, not under a TMPDIR much longer than that.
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
