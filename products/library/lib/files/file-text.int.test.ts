/**
 * A file's words on its own page (lib/files/read.ts `readableFileText`): shown to whoever reads the page, cut at what
 * a page shows, and never for a version that is flagged, a page in the trash, or a person who cannot open the page.
 */
import { describe, expect, it } from "vitest";
import { getDb } from "@/lib/db/client";
import { trashPage } from "@/lib/pages/write";
import { seedFilePage, seedOrg, seedPerson, seedSpace } from "@/lib/test/shell-factories";
import { FILE_TEXT_SHOWN, readableFileText } from "./read";

const db = () => getDb();

async function world() {
  const org = await seedOrg();
  const author = await seedPerson(org, { name: "Ada Author" });
  const reader = await seedPerson(org, { name: "Rae Reader" });
  const stranger = await seedPerson(org, { name: "Sol Stranger" });
  const space = await seedSpace(org, { name: "Team", visibility: "private", members: [[author.id, "manage"], [reader.id, "read"]] });
  return { org, author, reader, stranger, space };
}

describe("a file's words on its page", () => {
  it("gives a reader of the page the words read from the version asked for", async () => {
    const { org, author, reader, space } = await world();
    const page = await seedFilePage(org, space.id, { title: "Agreement.docx", text: "Master services agreement.\nTerm: twelve months.", authorId: author.id });
    expect(await readableFileText(db(), reader, page, 1)).toEqual({ text: "Master services agreement.\nTerm: twelve months.", more: false });
    expect(await readableFileText(db(), reader, page, 2)).toBeNull();
  });

  it("cuts a long file at what a page shows, and says there is more", async () => {
    const { org, author, space } = await world();
    const page = await seedFilePage(org, space.id, { title: "Long.docx", text: "word ".repeat(FILE_TEXT_SHOWN), authorId: author.id });
    const got = await readableFileText(db(), author, page, 1);
    expect(got!.text).toHaveLength(FILE_TEXT_SHOWN);
    expect(got!.more).toBe(true);
  });

  it("gives nothing to a person who cannot open the page, for a flagged version, or once the page is in the trash", async () => {
    const { org, author, stranger, space } = await world();
    const page = await seedFilePage(org, space.id, { title: "Agreement.docx", text: "Master services agreement.", authorId: author.id });
    expect(await readableFileText(db(), stranger, page, 1)).toBeNull();
    const flagged = await seedFilePage(org, space.id, { title: "Keys.docx", text: "token: [credential]", authorId: author.id, flagged: true });
    expect(await readableFileText(db(), author, flagged, 1)).toBeNull();
    await trashPage(db(), author, page);
    expect(await readableFileText(db(), author, page, 1)).toBeNull();
  });
});
