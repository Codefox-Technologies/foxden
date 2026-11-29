import { randomBytes } from "node:crypto";
import postgres from "postgres";

/**
 * A throwaway Postgres database for one test file.
 *
 * Tests that touch the store need a real Postgres (the store's SQL is the thing
 * under test). TEST_DATABASE_URL names a server and a database this role can
 * connect to and CREATE DATABASE from; each file gets its own database on it,
 * so files run in parallel without seeing each other's rows, and the database
 * is dropped when the file finishes. Unset, it is the local default a Homebrew
 * or Postgres.app install answers on. CI sets it (arctic-verify.yml).
 *
 * Call before importing lib/db: this sets DATABASE_URL, which the store reads
 * on first use.
 *
 *   const testDb = await createTestDatabase();
 *   const db = await import("./db");
 *   await db.applySchema();
 *   afterAll(() => testDb.drop());
 */
export async function createTestDatabase(): Promise<{ url: string; drop: () => Promise<void> }> {
  const admin = process.env.TEST_DATABASE_URL?.trim() || "postgres://localhost:5432/postgres";
  const name = `arctic_test_${randomBytes(6).toString("hex")}`;
  const server = postgres(admin, { max: 1, onnotice: () => {} });
  await server.unsafe(`create database ${name}`);
  await server.end();

  const url = new URL(admin);
  url.pathname = `/${name}`;
  const previous = process.env.DATABASE_URL;
  process.env.DATABASE_URL = url.toString();

  return {
    url: url.toString(),
    async drop() {
      // Close the store's pool first, or the drop waits on its connections.
      const { closeDb } = await import("../lib/db");
      await closeDb();
      if (previous === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = previous;
      const s = postgres(admin, { max: 1, onnotice: () => {} });
      await s.unsafe(`drop database if exists ${name} with (force)`);
      await s.end();
    },
  };
}
