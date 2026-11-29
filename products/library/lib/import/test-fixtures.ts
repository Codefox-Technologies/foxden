/**
 * What the export and import tests share: a file store in a temp directory, and a second database on
 * the test server, migrated from nothing, for "a fresh install" (§5.5). Each is removed afterwards.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { orgIdForDomain } from "@codefox/shared/tenancy/domains.ts";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import { randomId } from "@codefox/shared/ids/index.ts";
import postgres from "postgres";
import { getDb, type Db } from "@/lib/db/client";
import * as schema from "@/lib/db/schema";
import { organisations, users } from "@/lib/db/schema";
import { volumeStore, type BlobStore } from "@/lib/files/store";
import { newId } from "@/lib/ids";
import { ensureDefaultSpaceTypes } from "@/lib/spaces/types";
import type { Viewer } from "@/lib/spaces/access";
import { oneWorkerAtATime, RUNTIME_ROLE_LOCK } from "@/lib/test/worker-db";

const roots: string[] = [];

export function freshStore(): BlobStore & { root: string } {
  const root = mkdtempSync(path.join(os.tmpdir(), "library-import-"));
  roots.push(root);
  return Object.assign(volumeStore(root), { root });
}

export function tempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "library-import-work-"));
  roots.push(dir);
  return dir;
}

export function removeTemp(): void {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
}

export interface FreshInstall {
  db: Db;
  drop(): Promise<void>;
}

/** A new database beside the test database, with every migration applied: nothing else in it. */
export async function freshInstall(): Promise<FreshInstall> {
  const name = `library_fresh_${randomId(8).toLowerCase().replace(/[^a-z0-9]/g, "x")}_test`;
  await getDb().execute(sql.raw(`CREATE DATABASE ${name}`));
  const url = new URL(process.env.DATABASE_URL!);
  url.pathname = `/${name}`;
  // The migrate ends in the runtime login's tail, which alters the cluster's library_app: one worker at a time.
  const migrated = await oneWorkerAtATime(RUNTIME_ROLE_LOCK, () =>
    spawnSync("node", ["scripts/db-migrate.mjs"], { cwd: path.resolve(__dirname, "..", ".."), env: { ...process.env, DATABASE_URL: url.toString() }, encoding: "utf8" }),
  );
  if (migrated.status !== 0) throw new Error(`migrating ${name} failed: ${migrated.stderr}`);
  const client = postgres(url.toString(), { max: 5, onnotice: () => {} });
  return {
    db: drizzle(client, { schema }),
    async drop() {
      await client.end();
      await getDb().execute(sql.raw(`DROP DATABASE ${name} WITH (FORCE)`));
    },
  };
}

/** An organisation and its first admin, as first boot makes them. */
export async function firstAdmin(db: Db, opts: { email?: string; name?: string } = {}): Promise<Viewer & { email: string }> {
  const domain = opts.email?.split("@")[1] ?? `${randomId(10).toLowerCase().replace(/[^a-z0-9]/g, "x")}.test`;
  const organisationId = orgIdForDomain(domain);
  await db.insert(organisations).values({ id: organisationId, domain, name: "Fresh org" }).onConflictDoNothing();
  await ensureDefaultSpaceTypes(db, organisationId);
  const id = newId("usr");
  const email = opts.email ?? `admin@${domain}`;
  await db.insert(users).values({ id, organisationId, email, name: opts.name ?? "Fresh Admin", role: "admin" });
  return { id, organisationId, role: "admin", email };
}
