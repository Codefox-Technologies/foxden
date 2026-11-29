import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, describe, expect, it } from "vitest";
import type { Db } from "@/lib/db/client";
import * as schema from "@/lib/db/schema";
import { allSaved, client, collabUp, duplicateStructs, holds, paragraphs, sleep, spawnCollab, storedDoc, type, until, type TestClient } from "@/lib/test/collab";
import { seedDocPage } from "@/lib/test/factories";

/**
 * The update drill (design §15.2, phase 0's acceptance), simulated faithfully: the collab service
 * as real processes, the database snapshot and restore exactly as packages/updater/update.sh takes
 * them (`pg_dump -Fc` and `DROP DATABASE ... WITH (FORCE)`, `CREATE DATABASE`, `pg_restore
 * --exit-on-error`, inside the database's own container), in update.sh's order with
 * `UPDATER_STOP_FIRST=collab app`:
 *
 *   editors typing on the old build -> stop-first (collab drains) -> snapshot -> the new build
 *   migrates (a migration that commits damage to the log) and starts, but its app never reports its
 *   commit, so its collab never serves -> the gate fails: the writers stop, the snapshot is restored
 *   -> the old build starts again -> the editors reconnect and replay.
 *
 * Its own database (`library_drill_test`) in the test container named by LIBRARY_TEST_PG_NAME, which
 * it execs into; run it with `npm run test:drill`. scripts/rollback-drill.sh is the same drill with
 * the real images and the real updater sidecar.
 */
const CONTAINER = process.env.LIBRARY_TEST_PG_NAME;
const PORT = Number(process.env.COLLAB_TEST_PORT || 3485);
const DRILL_DB = "library_drill_test";
const OLD = "a".repeat(40);
const NEW = "b".repeat(40);
const ROOT = path.resolve(__dirname, "..");

function psql(database: string, statement: string): string {
  return execFileSync("docker", ["exec", CONTAINER!, "psql", "-v", "ON_ERROR_STOP=1", "-U", "postgres", "-d", database, "-tAc", statement], { encoding: "utf8" });
}

describe("the update drill", () => {
  if (!CONTAINER) throw new Error("the drill execs into the test database's container: set LIBRARY_TEST_PG_NAME (npm run db:test prints it)");
  const url = new URL(process.env.DATABASE_URL!);
  url.pathname = `/${DRILL_DB}`;
  const drillUrl = url.toString();
  const work = mkdtempSync(path.join(os.tmpdir(), "library-drill-"));
  let pool: ReturnType<typeof postgres> | null = null;
  const connect = (): Db => drizzle((pool = postgres(drillUrl, { max: 4, onnotice: () => {} })), { schema });
  afterAll(async () => {
    await pool?.end();
    psql("postgres", `DROP DATABASE IF EXISTS ${DRILL_DB} WITH (FORCE)`);
    rmSync(work, { recursive: true, force: true });
  });

  it("loses no acknowledged edit and replays every unacknowledged one when a deploy rolls back", async () => {
    psql("postgres", `DROP DATABASE IF EXISTS ${DRILL_DB} WITH (FORCE)`);
    psql("postgres", `CREATE DATABASE ${DRILL_DB}`);
    const migrated = spawnSync("node", ["scripts/db-migrate.mjs"], { cwd: ROOT, env: { ...process.env, DATABASE_URL: drillUrl }, encoding: "utf8" });
    expect(migrated.status, migrated.stderr).toBe(0);
    let db = connect();
    const s = await seedDocPage(db);

    // The app's health endpoint, as the collab service sees it: the old build's app is the one up
    // throughout (the new one never reports its commit).
    const app = http.createServer((_, res) => res.end(JSON.stringify({ ok: true, version: OLD })));
    await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
    const appUrl = `http://127.0.0.1:${(app.address() as { port: number }).port}/api/health`;
    const build = (sha: string) => spawnCollab({ DATABASE_URL: drillUrl, COLLAB_PORT: String(PORT), GIT_SHA: sha, COLLAB_APP_HEALTH_URL: appUrl });

    let collab = build(OLD);
    const team: TestClient[] = [];
    try {
      await collabUp(PORT);
      const ws = `ws://127.0.0.1:${PORT}/collab`;
      team.push(client(ws, s), client(ws, s), client(ws, s));
      await allSaved(team);
      const seen = team.map(() => new Set<string>());
      team.forEach((c, i) => c.provider.subscribe(() => seen[i]!.add(c.provider.snapshot.status)));

      const typed: string[] = [];
      let typing = true;
      const typists = team.map(async (c, i) => {
        for (let k = 0; typing; k++) {
          typed.push(`c${i}-${k}`);
          type(c.provider.doc, `c${i}-${k}`);
          await sleep(3 + Math.random() * 10);
        }
      });
      await sleep(1500);

      // Stop-first: collab drains (SIGTERM, what `docker compose stop` sends) and stops.
      const inFlight = team.reduce((n, c) => n + c.net.inFlight(), 0);
      collab.child.kill("SIGTERM");
      await collab.exited;
      const ackedByOld = team.reduce((n, c) => n + c.net.ledger.acked.length, 0);

      // The snapshot, as update.sh takes it, and its check.
      await pool!.end();
      const snap = path.join(work, "pre-update.pgdump");
      writeFileSync(snap, execFileSync("docker", ["exec", CONTAINER, "pg_dump", "-U", "postgres", "-Fc", DRILL_DB], { maxBuffer: 1 << 30 }));
      execFileSync("docker", ["exec", "-i", CONTAINER, "pg_restore", "-l"], { input: readFileSync(snap), stdio: ["pipe", "ignore", "inherit"] });

      // The new build migrates (committing damage to the log) and starts; its app never reports its
      // commit, so its collab never serves, and the gate fails.
      psql(DRILL_DB, "CREATE TABLE drill_new_build_was_here (); DELETE FROM doc_updates WHERE seq % 2 = 0;");
      collab = build(NEW);
      await sleep(3000);
      expect((await fetch(`http://127.0.0.1:${PORT}/health`)).status).toBe(503);
      expect(team.reduce((n, c) => n + c.net.ledger.acked.length, 0)).toBe(ackedByOld); // the failing build acknowledged nothing

      // Rolling back: the writers stop, the snapshot goes back, the old build starts again.
      collab.child.kill("SIGTERM");
      await collab.exited;
      psql("postgres", `DROP DATABASE IF EXISTS ${DRILL_DB} WITH (FORCE)`);
      psql("postgres", `CREATE DATABASE ${DRILL_DB} OWNER postgres`);
      execFileSync("docker", ["exec", "-i", CONTAINER, "pg_restore", "-U", "postgres", "-d", DRILL_DB, "--exit-on-error"], { input: readFileSync(snap) });
      // The strict claim, before any browser replays anything: every edit an editor was told is
      // saved is in the restored database itself.
      db = connect();
      const restored = await storedDoc(s.pageId, db);
      const ackedBeforeRollback = team.flatMap((c) => c.net.ledger.acked);
      expect(ackedBeforeRollback.filter((u) => !holds(restored, u))).toHaveLength(0);
      await pool!.end();
      collab = build(OLD);
      await collabUp(PORT);

      await sleep(1000);
      typing = false;
      await Promise.all(typists);
      await allSaved(team, 60_000);
      await until(() => team.every((c) => paragraphs(c.provider.doc).length === typed.length), 10_000, "every edit on every client");

      db = connect();
      expect(await db.execute(sql`SELECT to_regclass('drill_new_build_was_here') AS t`)).toEqual([{ t: null }]);
      const stored = await storedDoc(s.pageId, db);
      const acked = team.flatMap((c) => c.net.ledger.acked);
      const lost = acked.filter((u) => !holds(stored, u));
      console.log(
        `rollback drill: ${typed.length} edits, ${ackedByOld} acknowledged before the stop, ${inFlight} in flight at the stop, ${acked.length - ackedByOld} acknowledged after the rollback, ${lost.length} acknowledged lost`,
      );
      for (const statuses of seen) expect(statuses).toContain("updating");
      expect(lost).toHaveLength(0);
      const kept = paragraphs(stored);
      expect(kept.slice().sort()).toEqual(typed.slice().sort()); // every edit exactly once
      for (const c of team) expect(paragraphs(c.provider.doc)).toEqual(kept);
      expect(await duplicateStructs(s.pageId, db)).toBe(0);
    } catch (err) {
      console.error(collab.stderr.join(""));
      throw err;
    } finally {
      for (const c of team) c.provider.destroy();
      collab.child.kill("SIGTERM");
      await collab.exited;
      app.close();
    }
  }, 180_000);
});
