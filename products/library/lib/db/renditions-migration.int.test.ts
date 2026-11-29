/**
 * Migration 0078 (one page per document, H8) on a database as an install has it at 0077: a doc and its PDF and Word
 * copies already there are left exactly as they were, none marked a rendition, and the column's checks hold.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { randomId } from "@codefox/shared/ids/index.ts";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, describe, expect, it } from "vitest";
import { getDb } from "@/lib/db/client";

const name = `library_renditions_mig_${randomId(8).toLowerCase().replace(/[^a-z0-9]/g, "x")}_test`;
let client: ReturnType<typeof postgres>;
afterAll(async () => {
  await client?.end();
  await getDb().execute(sql.raw(`DROP DATABASE IF EXISTS ${name}`));
});

describe("migration 0078: renditions", () => {
  it("marks nothing an install already holds, and keeps a rendition a file, never its own", async () => {
    await getDb().execute(sql.raw(`CREATE DATABASE ${name}`));
    const url = new URL(process.env.DATABASE_URL!);
    url.pathname = `/${name}`;
    client = postgres(url.toString(), { max: 2, onnotice: () => {} });
    const dir = path.join(__dirname, "migrations");
    const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
    for (const f of files.filter((f) => f < "0078")) await client.unsafe(readFileSync(path.join(dir, f), "utf8"));
    await client.unsafe(`
      INSERT INTO organisations (id, domain, name) VALUES ('org_a', 'a.test', 'Acme');
      INSERT INTO users (id, organisation_id, email, name, role) VALUES ('usr_a', 'org_a', 'ada@a.test', 'Ada', 'admin');
      INSERT INTO spaces (id, organisation_id, kind, slug, name, visibility, owner_id, created_channel) VALUES ('spc_a', 'org_a', 'personal', 'ada', 'Ada', 'private', 'usr_a', 'editor');
      INSERT INTO pages (id, organisation_id, space_id, sort_key, kind, title) VALUES
        ('pge_doc', 'org_a', 'spc_a', 'a0', 'doc', 'Sales system'),
        ('pge_pdf', 'org_a', 'spc_a', 'a1', 'file', 'Sales_system.pdf'),
        ('pge_word', 'org_a', 'spc_a', 'a2', 'file', 'Sales_system.docx');`);
    const before = await client`SELECT * FROM pages ORDER BY id`;
    for (const f of files.filter((f) => f >= "0078")) await client.unsafe(readFileSync(path.join(dir, f), "utf8"));

    const after = await client`SELECT * FROM pages ORDER BY id`;
    expect(after.map((r) => r.rendition_of)).toEqual([null, null, null]);
    expect(after.map(({ rendition_of: _, ...rest }) => rest)).toEqual(before.map((r) => ({ ...r })));

    // A file may be marked; a doc may not be one, nor a page its own.
    await client`UPDATE pages SET rendition_of = 'pge_doc' WHERE id = 'pge_pdf'`;
    await expect(client`UPDATE pages SET rendition_of = 'pge_pdf' WHERE id = 'pge_doc'`).rejects.toThrow(/pages_rendition_is_a_file/);
    await expect(client`UPDATE pages SET rendition_of = 'pge_word' WHERE id = 'pge_word'`).rejects.toThrow(/pages_not_own_rendition/);
    // Its doc purged from the trash clears the mark.
    await client`DELETE FROM pages WHERE id = 'pge_doc'`;
    expect((await client`SELECT rendition_of FROM pages WHERE id = 'pge_pdf'`)[0]!.rendition_of).toBeNull();
  });
});
