import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { verifyObjectRequest, type ObjectMethod } from "@codefox/shared/storage/library-wire.ts";
import { newId } from "@/common/ids";

/**
 * Before Fennec's old files move to Library: an upload whose stored name
 * is not a store key (a space in its extension) is saved again under a valid name, its row repointed, and the old
 * file removed, so the move leaves nothing behind. A valid name is never touched; a run twice changes nothing more.
 */
const SECRET = "fennec-files-secret-0123456789abcdef0123456789";
const objects = new Map<string, Uint8Array>();
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

describe("rekeyUnkeyedUploads", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let dealId: string;
  const dir = path.resolve("uploads");

  beforeAll(async () => {
    process.env.LIBRARY_FILES_SECRET = SECRET;
    process.env.LIBRARY_ORIGIN = "https://library.rekey.test";
    vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      const method = (init?.method ?? "GET") as ObjectMethod;
      const v = verifyObjectRequest({ method, path: url.pathname, headers: new Headers(init?.headers), secretFor: () => SECRET });
      if (!v.ok) return Response.json({ error: v.code }, { status: v.status });
      if (method === "PUT") {
        const body = new Uint8Array(await new Response(init!.body as BodyInit).arrayBuffer());
        if (objects.has(v.key)) return Response.json({ error: "exists" }, { status: 409 });
        objects.set(v.key, body);
        return Response.json({}, { status: 201 });
      }
      const bytes = objects.get(v.key);
      if (!bytes) return Response.json({ error: "not_found" }, { status: 404 });
      return new Response(method === "HEAD" ? null : new Uint8Array(bytes), { headers: { etag: `"${sha(bytes)}"` } });
    });
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    const userId = newId("usr");
    const brandId = newId("br");
    const pipelineId = newId("pip");
    const stageId = newId("stg");
    const contactId = newId("con");
    dealId = newId("dl");
    await db.insert(schema.users).values({ id: userId, email: `${userId}@test.local`, name: "Rekey Owner", role: "admin" });
    await db.insert(schema.brands).values({ id: brandId, slug: brandId, name: "Rekey Brand" });
    await db.insert(schema.pipelines).values({ id: pipelineId, brandId, slug: pipelineId, name: "Rekey Pipeline" });
    await db.insert(schema.pipelineStages).values({ id: stageId, pipelineId, name: "Rekey", slug: `rekey-${pipelineId}`, position: 1 });
    await db.insert(schema.contacts).values({ id: contactId, firstName: "Rex", lastName: "Key" });
    await db.insert(schema.deals).values({ id: dealId, pipelineId, stageId, contactId, ownerId: userId, title: "Rekey deal", currency: "AED", status: "open" });
    await mkdir(dir, { recursive: true });
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    delete process.env.LIBRARY_FILES_SECRET;
    delete process.env.LIBRARY_ORIGIN;
    await sql.end({ timeout: 5 });
  });

  it("saves an unkeyed upload under a valid name, repoints its row, removes the old file, and leaves valid names alone", async () => {
    const { rekeyUnkeyedUploads } = await import("@/modules/client-record/rekey-uploads");
    const bad = `${newId("prop")}.p df`;
    const good = `${newId("prop")}.pdf`;
    await writeFile(path.join(dir, bad), "old bytes");
    const badId = newId("prp");
    const goodId = newId("prp");
    await db.insert(schema.proposals).values([
      { id: badId, dealId, name: "Old", storedName: bad, fileName: "Old.p df" },
      { id: goodId, dealId, name: "New", storedName: good, fileName: "New.pdf" },
    ]);

    const first = await rekeyUnkeyedUploads(db);
    const mine = first.rekeyed.find((r) => r.from === bad);
    expect(mine).toBeDefined();
    const [row] = await db.select({ storedName: schema.proposals.storedName }).from(schema.proposals).where(eq(schema.proposals.id, badId));
    expect(row!.storedName).toBe(mine!.to);
    expect(new TextDecoder().decode(objects.get(mine!.to))).toBe("old bytes");
    expect(existsSync(path.join(dir, bad))).toBe(false);
    expect(first.rekeyed.some((r) => r.from === good)).toBe(false);

    const second = await rekeyUnkeyedUploads(db);
    expect(second.rekeyed.some((r) => r.from === bad || r.to === mine!.to)).toBe(false);
    await rm(path.join(dir, bad), { force: true });
  });
});
