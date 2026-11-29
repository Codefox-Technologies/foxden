// Security review S7a: a purged file version's extracted text survived in `page_search`,
// and the purge cleared the version's credential flag, so agents could read it there.
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { eq, sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { getDb } from "@/lib/db/client";
import { fileTexts, versions } from "@/lib/db/schema";
import { search } from "@/lib/search/query";
import { chunks, makePdf } from "@/lib/test/pdf";
import { seedOrg, seedPerson, seedSpace } from "@/lib/test/shell-factories";
import { extractVersion } from "./extract";
import { purgeFileVersions } from "./purge";
import { volumeStore } from "./store";
import { uploadFilePage } from "./upload";

const db = () => getDb();
const root = mkdtempSync(path.join(os.tmpdir(), "library-review-purge-"));
const store = volumeStore(root);
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("purge of a file version and the search index", () => {
  it("leaves no trace of the purged text in page_search, nor in a search snippet", async () => {
    const org = await seedOrg();
    const admin = await seedPerson(org, { role: "admin" });
    const reader = await seedPerson(org);
    const space = await seedSpace(org, { members: [[admin.id, "manage"], [reader.id, "read"]] });
    const secretWord = `Quokkasecret${randomBytes(4).toString("hex")}`;
    const made = await uploadFilePage(
      { actor: { ...admin, kind: "person" }, spaceId: space.id, fileName: "termination.pdf", body: chunks(makePdf([`Employee ${secretWord} dismissed for cause`])) },
      { store },
    );
    if (!made.ok) throw new Error("upload failed");
    const [v] = await db().select().from(versions).where(eq(versions.pageId, made.pageId));
    await extractVersion(db(), store, v!.id);

    const purged = await purgeFileVersions({ actorId: admin.id, organisationId: org.id, pageId: made.pageId, versions: [1], reason: "legal deletion request" });
    expect(purged).toMatchObject({ ok: true, versions: [1] });
    expect(await db().select().from(fileTexts).where(eq(fileTexts.versionId, v!.id))).toEqual([]);

    // Before the fix the index row still held the extracted text of the purged version.
    const [row] = (await db().execute(sql`SELECT body FROM page_search WHERE page_id = ${made.pageId}`)) as unknown as Array<{ body: string }>;
    expect.soft(row!.body).not.toContain(secretWord);

    // And any reader of the space finds it, with the purged sentence as the snippet.
    const found = await search(db(), { id: reader.id, organisationId: org.id, role: "member" }, secretWord);
    expect.soft(found.hits.map((h) => h.snippet.map((p) => p.text).join(""))).toEqual([]);
  });
});
