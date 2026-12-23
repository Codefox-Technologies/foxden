/**
 * Services a release took out of a product's compose file (manifest `stack.retiredServices`), removed from the box
 * before the box updater applies the build.
 *
 * The updater runs `up -d <services>` with no `--remove-orphans` (packages/updater/update.sh says why), so a service
 * the new compose file no longer has keeps running on its old image. That is harmless only until the new build
 * publishes the same host port from another service (Fennec's MCP once moved into `worker` on 127.0.0.1:3011, a web app
 * moved into `api` on 127.0.0.1:8080): then `up -d` fails on the bound port and the update rolls back. So the retired
 * containers go first, found by compose's own labels, which needs no compose file and no profile. If the build does
 * not land, `restoreRetired` starts them again from the compose file that came back with the old build.
 */
import { QUICK_TIMEOUT_MS, type CommandRunner } from "../ports/runner.ts";

/** The containers of `service` in compose project `project`, running or not. */
async function containersOf(runner: CommandRunner, project: string, service: string): Promise<string[]> {
  const r = await runner.run(
    ["docker", "ps", "-aq", "--filter", `label=com.docker.compose.project=${project}`, "--filter", `label=com.docker.compose.service=${service}`],
    { timeoutMs: QUICK_TIMEOUT_MS },
  );
  if (r.code !== 0) return [];
  return r.stdout.split("\n").map((l) => l.trim()).filter((l) => l !== "");
}

/** Removes every container of the retired services. Returns the services that had one (what a rollback starts again). */
export async function retireServices(runner: CommandRunner, project: string, services: readonly string[]): Promise<{ removed: string[]; failed: string[] }> {
  const removed: string[] = [];
  const failed: string[] = [];
  for (const service of services) {
    const ids = await containersOf(runner, project, service);
    if (ids.length === 0) continue;
    // Killed and removed in one step: the service is gone from the new build, so nothing waits on it draining.
    const r = await runner.run(["docker", "rm", "-f", ...ids], { timeoutMs: 120_000 });
    (r.code === 0 ? removed : failed).push(service);
  }
  return { removed, failed };
}

/** Starts the removed services again, from the compose file the old build came back with. Best effort: a rollback is
 * already being reported, and the operator reads this one's failure from `foxden status`. */
export async function restoreRetired(
  runner: CommandRunner,
  composeArgv: readonly string[],
  env: Record<string, string>,
  services: readonly string[],
): Promise<boolean> {
  if (services.length === 0) return true;
  const r = await runner.run([...composeArgv, "up", "-d", "--no-deps", ...services], { env, timeoutMs: 300_000 });
  return r.code === 0;
}
