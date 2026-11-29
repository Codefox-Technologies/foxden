/**
 * Pin the config home the test suite reads, for the same reason as
 * `pin-terminal.ts`: the gate must not depend on what the developer's own
 * `foxden login` / `foxden connect` left in `~/.config/foxden`.
 *
 * Two ways that leaked, both reproduced on a Mac on 2026-09-07 by pointing HOME
 * at a scratch dir carrying a real-looking `connection.json`:
 *
 *   - a saved connection at 0600 is folded into every command's argv as
 *     `--host`, so `foxden update` on a laptop stops refusing "this machine is
 *     a Mac" and refuses about the box instead — 1 failure;
 *   - a saved connection at any *other* mode trips `readPrivateFile`'s warning,
 *     which lands on the stream the `--help --json` tests assert is exactly one
 *     document — 15 failures.
 *
 * Neither is a regression, and neither is visible to whoever writes the test:
 * the file is outside the repo and the assertion that breaks is about copy.
 *
 * The scratch home is per run and empty, which is the state CI is in. A test
 * that needs a saved connection seeds one through `FakeFs` or points `env` at
 * its own temp dir — this file changes nothing for those, it only makes the
 * fall-through case hermetic. The commands themselves still take the
 * environment as a dep (plan §10b); this pins the value `main` picks up when a
 * test does not name one.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const home = mkdtempSync(join(tmpdir(), "foxden-test-home-"));

process.env.HOME = home;
process.env.XDG_CONFIG_HOME = join(home, ".config");
// Windows' spelling of the same thing — `configHome` falls back to it.
process.env.USERPROFILE = home;
// Left set, these outrank the pinned home for the socket and cache paths.
delete process.env.XDG_RUNTIME_DIR;
delete process.env.XDG_CACHE_HOME;
