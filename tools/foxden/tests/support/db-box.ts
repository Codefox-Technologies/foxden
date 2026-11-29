/**
 * A product's own Postgres as the `foxden db` reads see it: the docker calls `readDbFacts` makes, answered by
 * predicate so their order does not matter. What `db.test.ts` and init's staged-major guard test share.
 */
import { stackFile } from "../../src/stack/files.ts";
import type { ScriptEntry } from "./fake-runner.ts";
import { FakeFs } from "./fake-runner.ts";
import { ok } from "./ops-box.ts";

export const PG16 = "postgres@sha256:cf78e76683b9ca8c5733cbbdce6c9262b45b6767934dd0a95e671f9a0fc20685";
export const PG17 = "postgres@sha256:266d3c257594e195b309ae9d1805e54c788f1d7b375f56bf6c367aac6c917e7b";

/** Pampas' real compose file, its db image swapped for `image`. */
export function pampasCompose(image = PG17): string {
  return stackFile("pampas", "docker-compose.deploy.yml").replace(PG17, image);
}

export interface DbBox {
  /** PG_VERSION in the data directory; null: unreadable. */
  data?: number | null;
  /** No db container at all. */
  noContainer?: boolean;
  running?: boolean;
  appRunning?: boolean;
  owner?: string;
  login?: string;
  /** The `rolsuper` answer for the login: "true", "false" or "missing". */
  superuser?: string;
  serverVersion?: string;
}

/** The db reads' answers, ahead of whatever else a test's runner answers. */
export function dbEntries(box: DbBox = {}): ScriptEntry[] {
  const running = box.running ?? true;
  const data = box.data === undefined ? 17 : box.data;
  const dataAnswer = data === null ? { code: 1, stdout: "", stderr: "No such file" } : ok(`${data}\n`);
  const isDocker = (a: string[], ...words: string[]) => a[0] === "docker" && words.every((w, i) => a[i + 1] === w);
  return [
    { match: (a) => isDocker(a, "compose") && a.includes("ps") && a.includes("-aq") && a.at(-1) === "db", result: ok(box.noContainer ? "" : "dbid\n") },
    { match: (a) => isDocker(a, "compose") && a.includes("ps") && a.includes("-q") && a.at(-1) === "app", result: ok(box.appRunning === false ? "" : "appid\n") },
    { match: (a) => isDocker(a, "container", "inspect"), result: ok(`${running}|sha256:imageid|volume pampas_pampas-pg\n`) },
    { match: (a) => isDocker(a, "image", "inspect"), result: { code: 1, stdout: "", stderr: "No such image" } },
    { match: (a) => isDocker(a, "exec", "dbid", "cat"), result: dataAnswer },
    { match: (a) => isDocker(a, "run") && a.includes("/d/PG_VERSION"), result: dataAnswer },
    { match: (a) => isDocker(a, "exec", "dbid", "sh"), result: ok(box.owner ?? "pampas") },
    { match: (a) => isDocker(a, "exec", "appid", "sh"), result: ok(box.login ?? "pampas") },
    {
      match: (a) => isDocker(a, "exec", "-i") && a.includes("psql"),
      result: ok(`${box.serverVersion ?? `${data ?? 17}.6`}|${box.superuser ?? "true"}\n`),
    },
  ];
}

/** Pampas installed at /opt/pampas: `.env`, its compose file on `image`, and the drill script (`drill: null` leaves
 * it out, a string replaces it). */
export function pampasFs(opts: { image?: string; drill?: string | null; upgradeScript?: boolean } = {}): FakeFs {
  const fs = new FakeFs();
  fs.seed("/opt/pampas/.env", "POSTGRES_PASSWORD=x\nCOMPOSE_PROFILES=updater\n", 0o600);
  fs.seed("/opt/pampas/docker-compose.deploy.yml", pampasCompose(opts.image));
  if (opts.drill !== null) fs.seed("/opt/pampas/deploy/restore-verify.sh", opts.drill ?? stackFile("pampas", "deploy/restore-verify.sh"), 0o700);
  if (opts.upgradeScript) fs.seed("/opt/pampas/deploy/pg-major-upgrade.sh", "#!/bin/sh\n", 0o700);
  return fs;
}
