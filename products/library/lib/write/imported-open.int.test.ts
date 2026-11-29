import { describe, expect, it } from "vitest";
import { getDb } from "@/lib/db/client";
import { versions } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { seedDocPage } from "@/lib/test/factories";
import { createSessionHooks } from "./session";
import { liveText, stateOf } from "./test-fixtures";

/**
 * A doc whose latest version came from an import by someone who is nobody here (a git author with no
 * account: `author_ids` empty, `imported_author` set) opens live like any other. Its live doc was seeded
 * with `author_ids[0]`, which such a version does not have, so the collab service could not open it and
 * the reader saw an empty, offline editor. Its importer stands in as the author of that first update.
 */
describe("opening a doc whose latest version was imported from someone who is nobody here", () => {
  it("goes live on that version, its text the version's", async () => {
    const s = await seedDocPage();
    await getDb().insert(versions).values({
      id: newId("ver"),
      organisationId: s.organisationId,
      pageId: s.pageId,
      number: 1,
      markdown: "Imported from git.\n\nA second paragraph.",
      authorIds: [],
      channel: "import",
      importedAuthor: "quietfox42",
      importedBy: s.userId,
    });
    await createSessionHooks(getDb()).open(s.pageId);
    expect(await stateOf(s.pageId)).toMatchObject({ state: "live", baseVersion: 1 });
    expect(await liveText(s.pageId)).toContain("A second paragraph.");
  });
});
