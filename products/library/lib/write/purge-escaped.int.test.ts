import { eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { getDb } from "@/lib/db/client";
import { versions } from "@/lib/db/schema";
import { seedDocPage } from "@/lib/test/factories";
import { purgeDocText } from "./purge";
import { createSessionHooks } from "./session";
import { editLive, liveText, write } from "./test-fixtures";

/**
 * Durability review D3, §5.3: a purge removes the text "from every copy Library holds".
 * It matched the versions on their stored markdown and the live doc on its plain text, and the codec
 * escapes markdown's punctuation (`_`, `*`, `` ` ``, `[`, `<`) when it writes a version. So for a value
 * holding any of those (an API key with underscores, a password with an asterisk) one of the two always
 * missed: given the value as a person sees it, the live doc was purged and every version still held it.
 */
const hooks = createSessionHooks();
const SECRET = "hunter2_prod_*db*_";
const unescape = (md: string) => md.replace(/\\(.)/g, "$1");

/** Whether any byte of the page's live doc (its snapshot and its log) spells `text` as given. */
async function liveBytesHold(pageId: string, text: string): Promise<boolean> {
  const [row] = (await getDb().execute(sql`
    SELECT EXISTS (SELECT 1 FROM doc_updates WHERE page_id = ${pageId} AND position(convert_to(${text}, 'UTF8') IN bytes) > 0)
        OR EXISTS (SELECT 1 FROM doc_state WHERE page_id = ${pageId} AND position(convert_to(${text}, 'UTF8') IN coalesce(snapshot, ''::bytea)) > 0) AS held`)) as unknown as Array<{ held: boolean }>;
  return row!.held;
}

describe("purging a value that markdown escapes", () => {
  it("removes it from the versions as well as the live doc", async () => {
    const s = await seedDocPage();
    expect(await write(s, "Notes.", { baseVersion: null })).toMatchObject({ ok: true, version: 1 });
    await hooks.open(s.pageId);
    // Someone pastes the password into the page, and the session is saved: version 2.
    await editLive(s, s.userId, (f) => {
      const p = new Y.XmlElement("paragraph");
      p.insert(0, [new Y.XmlText(`The password is ${SECRET} for now.`)]);
      f.push([p]);
    });
    expect(await hooks.save(s.pageId, { authorIds: [s.userId] })).toMatchObject({ ok: true, version: 2 });
    const stored = await getDb().select({ number: versions.number, markdown: versions.markdown }).from(versions).where(eq(versions.pageId, s.pageId));
    expect(stored.some((v) => unescape(v.markdown ?? "").includes(SECRET))).toBe(true);

    const result = await purgeDocText({ actorId: s.userId, organisationId: s.organisationId, pageId: s.pageId, text: SECRET, versions: [1, 2], reason: "leaked password" });
    expect(result).toMatchObject({ ok: true });
    expect(await liveText(s.pageId)).not.toContain("hunter2");

    // Before the fix `result.versions` was [] and version 2 still read `hunter2\_prod\_\*db\*\_`.
    const after = await getDb().select({ number: versions.number, markdown: versions.markdown }).from(versions).where(eq(versions.pageId, s.pageId));
    expect(after.filter((v) => unescape(v.markdown ?? "").includes(SECRET)).map((v) => v.number), JSON.stringify(result)).toEqual([]);
  });

  it("removes it given as a version spells it, from a version an agent spelled another way and from the live doc's copy of that spelling", async () => {
    const s = await seedDocPage();
    // An agent's spelling, escaped only where it must be: it reads as SECRET, and the live doc's
    // paragraph keeps that source spelling to write it back the same way.
    const agents = "Key: hunter2_prod_\\*db\\*_ here.";
    expect(await write(s, agents, { baseVersion: null })).toMatchObject({ ok: true, version: 1 });
    await hooks.open(s.pageId);
    expect(await liveText(s.pageId)).toContain("hunter2_prod_\\*db\\*_");
    expect(await liveBytesHold(s.pageId, "hunter2_prod_\\*db\\*_")).toBe(true);

    // The admin copies the value as the codec writes it, every punctuation mark escaped.
    const asWritten = "hunter2\\_prod\\_\\*db\\*\\_";
    const result = await purgeDocText({ actorId: s.userId, organisationId: s.organisationId, pageId: s.pageId, text: asWritten, versions: [1], reason: "leaked password" });
    expect(result).toMatchObject({ ok: true, versions: [1] });

    const [v1] = await getDb().select({ markdown: versions.markdown }).from(versions).where(eq(versions.pageId, s.pageId));
    expect(unescape(v1!.markdown ?? "")).not.toContain("hunter2");
    expect(await liveText(s.pageId)).not.toContain("hunter2");
    expect(await liveBytesHold(s.pageId, "hunter2")).toBe(false);
  });
});
