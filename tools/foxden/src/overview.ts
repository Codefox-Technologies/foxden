/**
 * How the apps on a server are doing, at a glance: what bare `foxden` opens with. Every reading is quick and they all go
 * out together; what is behind a problem is `foxden status`'s to say.
 */
import { probeHealth } from "./adapters/health.ts";
import { ADMIN_APP_ID, plainName } from "./catalog.ts";
import { installedOn, type Installed } from "./commands/domain.ts";
import { AUTO_UPDATE_KEY, settingOf } from "./commands/update-auto.ts";
import { effectiveValue } from "./env/parse.ts";
import { publicOriginKey } from "./manifest/keys.ts";
import type { FsPort } from "./ports/fs.ts";
import { QUICK_TIMEOUT_MS, type CommandRunner } from "./ports/runner.ts";

const HEALTH_TIMEOUT_MS = 4_000;

/** An app that does not answer yet is starting while its containers are younger than this. */
const STARTING_MS = 3 * 60_000;

export interface AppLook {
  id: string;
  /** Its plain name: Customers. */
  name: string;
  /** `https://crm.example.com`, or null when its settings name none. */
  address: string | null;
  state: "running" | "starting" | "down";
  /** How long ago it was last backed up, in milliseconds; null when it never was. */
  backupAgeMs: number | null;
  updatesItself: boolean;
}

export async function lookAt(box: { fs: FsPort; runner: CommandRunner; fetchImpl: typeof fetch; now?: () => number }): Promise<AppLook[]> {
  const now = (box.now ?? Date.now)();
  const installed = await installedOn(box.fs);
  if (installed.length === 0) return [];
  const [answering, young, backups] = await Promise.all([
    Promise.all(installed.map(({ manifest }) => probeHealth(box.fetchImpl, manifest.health.url, HEALTH_TIMEOUT_MS, manifest.health.versionField).then((h) => h.ok))),
    youngProjects(box.runner, now),
    newestBackups(box.runner, installed),
  ]);
  const looks = installed.map((app, i): AppLook => {
    const { id, installDir, stack } = app.manifest;
    const backedUp = backups.get(installDir);
    return {
      id,
      name: plainName(id),
      address: addressOf(app),
      state: answering[i] ? "running" : young.has(stack.name) ? "starting" : "down",
      backupAgeMs: backedUp === undefined ? null : Math.max(0, now - backedUp),
      updatesItself: app.manifest.updater !== undefined && settingOf(app.env, AUTO_UPDATE_KEY) === "1",
    };
  });
  // Admin last: it looks after the others.
  return [...looks.filter((l) => l.id !== ADMIN_APP_ID), ...looks.filter((l) => l.id === ADMIN_APP_ID)];
}

export function addressOf(app: Installed): string | null {
  const key = publicOriginKey(app.manifest);
  const origin = key === null ? "" : effectiveValue(app.env.get(key) ?? "").trim();
  return origin === "" ? null : origin.replace(/\/+$/, "");
}

/** The compose projects with a container started in the last few minutes. */
async function youngProjects(runner: CommandRunner, now: number): Promise<Set<string>> {
  const out = new Set<string>();
  const res = await runner
    .run(["docker", "ps", "--format", '{{.Label "com.docker.compose.project"}}\t{{.RunningFor}}\t{{.CreatedAt}}'], { timeoutMs: QUICK_TIMEOUT_MS })
    .catch(() => null);
  for (const line of res?.code === 0 ? res.stdout.split("\n") : []) {
    const [project, , created] = line.split("\t");
    // "2026-12-23 11:29:35 +0000 UTC": the zone's name after its offset is what Date cannot read.
    const at = Date.parse((created ?? "").replace(/ [A-Z]+$/, "").replace(/^(\S+) (\S+) ([+-]\d{2})(\d{2})$/, "$1T$2$3:$4"));
    if (project && Number.isFinite(at) && now - at < STARTING_MS) out.add(project);
  }
  return out;
}

/** The time of the newest file in each app's own backups folder, by install directory. */
async function newestBackups(runner: CommandRunner, installed: readonly Installed[]): Promise<Map<string, number>> {
  const dirs = installed.map((a) => `${a.manifest.installDir}/backups`);
  // `find` fails when one folder is missing, and still lists the others.
  const res = await runner.run(["find", ...dirs, "-maxdepth", "1", "-type", "f", "-printf", "%T@ %h\\n"], { timeoutMs: QUICK_TIMEOUT_MS }).catch(() => null);
  const out = new Map<string, number>();
  for (const line of (res?.stdout ?? "").split("\n")) {
    const space = line.indexOf(" ");
    const at = Number.parseFloat(line.slice(0, space)) * 1000;
    const dir = line.slice(space + 1).replace(/\/backups$/, "");
    if (space > 0 && Number.isFinite(at) && at > (out.get(dir) ?? 0)) out.set(dir, at);
  }
  return out;
}
