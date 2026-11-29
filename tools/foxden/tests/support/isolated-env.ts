/**
 * An environment record with its own empty config home, for the tests that go
 * through `main()`.
 *
 * `main` is the one place that reads the process (plan §10b), and it takes the
 * environment as `MainDeps.env` precisely so a test can say which one. A test
 * that omits it inherits the developer's, and the saved connection under
 * `~/.config/foxden` is then folded into the command's argv as `--host` — which
 * changes which refusal comes back. `tests/support/pin-home.ts` makes that safe
 * for the whole suite; naming it here as well keeps the reason readable at the
 * call site, where the expectation is written.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Just the home keys — spread over `process.env` at the moment of the call,
 * for a test that also varies the environment (`FOXDEN_ASCII`) per case. */
export function isolatedConfigHome(label: string): Record<string, string> {
  const home = mkdtempSync(join(tmpdir(), `foxden-${label}-`));
  return { HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: join(home, ".config") };
}

export function isolatedEnv(label: string): Record<string, string | undefined> {
  return { ...process.env, ...isolatedConfigHome(label) };
}
