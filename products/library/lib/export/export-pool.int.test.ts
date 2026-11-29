import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { finished } from "node:stream/promises";
import { sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { ensurePersonalSpace } from "@/lib/auth/provision";
import { getDb } from "@/lib/db/client";
import { volumeStore } from "@/lib/files/store";
import { uploadFilePage } from "@/lib/files/upload";
import { chunks } from "@/lib/test/pdf";
import { seedOrg, seedPerson, type Org } from "@/lib/test/shell-factories";
import { startExport } from "./export";

/**
 * Security review: every export held one of the app pool's ten connections, in an open
 * transaction, for as long as its reader took, and any person may export their own personal space:
 * ten unread downloads left the app no connection at all. An export now reads on a connection of its
 * own, one per person at a time, and one left waiting on a stalled reader fails and lets it go.
 */

const db = () => getDb();
const root = mkdtempSync(path.join(os.tmpdir(), "library-export-pool-"));
const store = volumeStore(root);
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** A person whose personal space holds a 4 MB file the extractor found clean: more than gzip buffers, so an unread export stalls. */
async function exporter(org: Org) {
  const member = await seedPerson(org);
  const personal = await ensurePersonalSpace(db(), member);
  const up = await uploadFilePage({ actor: { ...member, kind: "person" }, spaceId: personal, fileName: "noise.bin", body: chunks(randomBytes(4 * 1024 * 1024)) }, { store });
  if (!up.ok) throw new Error(up.message);
  await db().execute(sql`UPDATE versions SET credential_flagged = false WHERE page_id = ${up.pageId}`);
  return { member, scope: { kind: "space" as const, spaceId: personal } };
}

/** Starts an export and reads it to the end; what a refusal said, or "read". */
async function readExport(viewer: Awaited<ReturnType<typeof seedPerson>>, scope: { kind: "space"; spaceId: string }): Promise<string> {
  const s = await startExport({ viewer, scope }, { store });
  if (!s.ok) return s.reason;
  s.stream.resume();
  await finished(s.stream);
  return "read";
}

const exportBackends = async () =>
  ((await db().execute(sql`SELECT count(*)::int AS n FROM pg_stat_activity WHERE application_name = 'library-export' AND datname = current_database()`)) as unknown as Array<{ n: number }>)[0]!.n;

describe("exports and the app's connections", () => {
  it("ten unread exports leave the app's pool free", async () => {
    const org = await seedOrg();
    const streams = [];
    for (let i = 0; i < 10; i++) {
      const { member, scope } = await exporter(org);
      const s = await startExport({ viewer: member, scope }, { store });
      if (!s.ok) throw new Error(s.message);
      s.stream.on("error", () => {});
      streams.push(s.stream); // never read: a slow or stalled download
    }
    await new Promise((r) => setTimeout(r, 1500));
    expect(await exportBackends()).toBe(10);
    const answered = await Promise.race([
      db().execute(sql`SELECT 1`).then(() => true),
      new Promise<boolean>((r) => setTimeout(() => r(false), 4000)),
    ]);
    for (const s of streams) s.destroy();
    expect(answered, "an unrelated query got a connection while ten exports were unread").toBe(true);
    await expect.poll(exportBackends, { timeout: 10_000 }).toBe(0);
  });

  it("runs one export per person at a time", async () => {
    const org = await seedOrg();
    const { member, scope } = await exporter(org);
    const first = await startExport({ viewer: member, scope }, { store });
    if (!first.ok) throw new Error(first.message);
    first.stream.on("error", () => {});
    expect(await startExport({ viewer: member, scope }, { store })).toMatchObject({ ok: false, reason: "busy" });

    // Someone else is not held up by it.
    const other = await exporter(org);
    expect(await readExport(other.member, other.scope)).toBe("read");

    // Read to the end, the first frees the person for the next.
    first.stream.resume();
    await finished(first.stream);
    await expect.poll(() => readExport(member, scope)).toBe("read");
  });

  it("fails, and lets its connection go, when its reader stops reading", async () => {
    const org = await seedOrg();
    const { member, scope } = await exporter(org);
    const s = await startExport({ viewer: member, scope }, { store, stallMs: 1000 });
    if (!s.ok) throw new Error(s.message);
    const failed = new Promise<Error>((r) => s.stream.on("error", r));
    await expect.poll(exportBackends).toBe(1);
    // Never read: a second after the reader last took anything, the export gives up.
    expect((await failed).message).toMatch(/stopped reading/);
    await expect.poll(exportBackends, { timeout: 10_000 }).toBe(0);
    await expect.poll(() => readExport(member, scope)).toBe("read");
  });
});
