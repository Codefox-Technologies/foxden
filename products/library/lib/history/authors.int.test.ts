import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { getDb } from "@/lib/db/client";
import { uploadFilePage } from "@/lib/files/upload";
import { volumeStore } from "@/lib/files/store";
import { createPage } from "@/lib/pages/write";
import type { Viewer } from "@/lib/spaces/access";
import { chunks } from "@/lib/test/pdf";
import { seedOrg, seedPerson, seedSpace } from "@/lib/test/shell-factories";
import { write } from "@/lib/write/test-fixtures";
import { pageAuthors } from "./authors";

/** "Show authors": who last wrote each block of a doc, as far as its reader may see. */

const db = () => getDb();
const as = (v: Viewer) => ({ ...v, kind: "person" as const });
const TOKEN = "ghp_0123456789abcdef0123456789abcdef0123"; // a GitHub token's shape, flagged by the shared scanner

async function setting() {
  const org = await seedOrg();
  const editor = await seedPerson(org, { name: "Ada Editor" });
  const other = await seedPerson(org, { name: "Bea Other" });
  const reader = await seedPerson(org, { name: "Cy Reader" });
  const space = await seedSpace(org, { visibility: "private", members: [[editor.id, "manage"], [other.id, "edit"], [reader.id, "read"]] });
  const { id } = await createPage(db(), editor, { spaceId: space.id, title: "Roadmap" });
  const save = async (who: Viewer, markdown: string) => {
    const r = await write({ organisationId: org.id, pageId: id, userId: who.id }, markdown);
    if (!r.ok) throw new Error(r.message);
    return r.version;
  };
  return { org, editor, other, reader, space, id, save };
}

describe("show authors", () => {
  it("gives a reader each block's version and the versions' authors by name", async () => {
    const s = await setting();
    const first = await s.save(s.editor, "We ship in May.\n\nThe team is three.\n");
    const second = await s.save(s.other, "We ship in June.\n\nThe team is three.\n");

    const found = await pageAuthors(db(), s.reader, s.id);
    expect(found).toMatchObject({
      kind: "ok",
      pageId: s.id,
      version: second,
      truncated: false,
      blocks: [
        { version: second, text: "We ship in June." },
        { version: first, text: "The team is three." },
      ],
    });
    expect(found?.kind === "ok" && found.versions).toEqual([
      { number: second, createdAt: expect.any(String), authors: ["Bea Other"], faces: [{ id: s.other.id, image: null }], machine: "Copied in", channel: "import" },
      { number: first, createdAt: expect.any(String), authors: ["Ada Editor"], faces: [{ id: s.editor.id, image: null }], machine: "Copied in", channel: "import" },
    ]);
  });

  it("sends no text for a latest version flagged for holding a credential", async () => {
    const s = await setting();
    const first = await s.save(s.editor, "Plain words.\n");
    const flagged = await s.save(s.other, `Plain words.\n\ndeploy key: ${TOKEN}\n`);
    for (const who of [s.reader, s.other]) {
      const found = await pageAuthors(db(), who, s.id);
      expect(found).toMatchObject({ kind: "ok", version: flagged, blocks: [{ version: first, text: "" }, { version: flagged, text: "" }] });
      expect(JSON.stringify(found)).not.toContain(TOKEN);
    }
  });

  it("is null for someone who cannot read the page, as for a missing one", async () => {
    const s = await setting();
    await s.save(s.editor, "Private plans.\n");
    const outsider = await seedPerson(s.org, { name: "Dee Outsider" });
    expect(await pageAuthors(db(), outsider, s.id)).toBeNull();
    expect(await pageAuthors(db(), await seedPerson(await seedOrg(), { role: "admin" }), s.id)).toBeNull();
    expect(await pageAuthors(db(), s.reader, "pge_missing")).toBeNull();
  });

  it("says a file page is not a doc", async () => {
    const s = await setting();
    const root = mkdtempSync(path.join(os.tmpdir(), "library-authors-"));
    const store = volumeStore(root);
    try {
      const made = await uploadFilePage({ actor: as(s.editor), spaceId: s.space.id, fileName: "a.bin", body: chunks(randomBytes(32)) }, { store });
      if (!made.ok) throw new Error("upload failed");
      expect(await pageAuthors(db(), s.reader, made.pageId)).toEqual({ kind: "unavailable", pageId: made.pageId, reason: "not-a-doc" });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
