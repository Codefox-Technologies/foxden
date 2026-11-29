import { eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { getDb, pgClient } from "@/lib/db/client";
import { DOC_CHANNEL, loadDoc, readUpdatesAfter } from "@/lib/doc/log";
import { audit, users } from "@/lib/db/schema";
import { seedDocPage } from "@/lib/test/factories";
import { purgeDocText, PURGED, type PurgeInput } from "./purge";
import { createSessionHooks } from "./session";
import { addUser, events, liveText, says, stateOf, type, versionRows, write } from "./test-fixtures";

const hooks = createSessionHooks();
const doc = (...blocks: string[]) => blocks.join("\n\n");
const SECRET = "ghp_Z8m3Qx7Lp2Rk9Vt4Wn6Bj1Ch5Df0Gs3Ea8Yu"; // a GitHub token's shape: the scanner flags it

/** Where the secret's bytes are in the database, table by table, read as raw bytes. */
async function rowsHolding(pageId: string, text: string) {
  const [row] = (await getDb().execute(sql`
    SELECT
      (SELECT count(*) FROM versions WHERE page_id = ${pageId}
          AND position(convert_to(${text}, 'UTF8') IN convert_to(coalesce(markdown, ''), 'UTF8')) > 0)::int AS versions,
      (SELECT count(*) FROM doc_updates WHERE page_id = ${pageId}
          AND position(convert_to(${text}, 'UTF8') IN bytes) > 0)::int AS updates,
      (SELECT count(*) FROM doc_state WHERE page_id = ${pageId}
          AND position(convert_to(${text}, 'UTF8') IN coalesce(snapshot, ''::bytea)) > 0)::int AS state,
      (SELECT count(*) FROM clashes WHERE page_id = ${pageId} AND position(${text} IN ranges::text) > 0)::int AS clashes,
      (SELECT count(*) FROM job_outbox WHERE payload->>'pageId' = ${pageId} AND position(${text} IN payload::text) > 0)::int AS events,
      (SELECT count(*) FROM write_receipts WHERE page_id = ${pageId} AND position(${text} IN result::text) > 0)::int AS receipts,
      (SELECT count(*) FROM audit WHERE subject_id = ${pageId} AND position(${text} IN detail::text || coalesce(reason, '')) > 0)::int AS audit
  `)) as unknown as Array<Record<string, number>>;
  return row!;
}

describe("purge of a doc's text (§5.3)", () => {
  it("is a manager's alone, with a reason, in their own organisation", async () => {
    const s = await seedDocPage();
    await write(s, doc("# Keys", SECRET), { baseVersion: null });
    const member = await addUser(s.organisationId);
    const other = await seedDocPage();
    const purge = (over: Partial<PurgeInput>) =>
      purgeDocText({ actorId: s.userId, organisationId: s.organisationId, pageId: s.pageId, text: SECRET, versions: [1], reason: "leaked token", ...over });

    expect(await purge({ actorId: member })).toEqual({ ok: false, reason: "forbidden" });
    expect(await purge({ actorId: other.userId })).toEqual({ ok: false, reason: "forbidden" });
    expect(await purge({ reason: "  " })).toEqual({ ok: false, reason: "no-reason" });
    expect(await purge({ text: "" })).toEqual({ ok: false, reason: "no-text" });
    expect(await purge({ pageId: other.pageId })).toEqual({ ok: false, reason: "not-found" });
    await getDb().update(users).set({ deactivatedAt: new Date() }).where(eq(users.id, s.userId));
    expect(await purge({})).toEqual({ ok: false, reason: "forbidden" });
    expect((await versionRows(s.pageId))[0]!.markdown).toContain(SECRET);
  });

  it("leaves the text in no row of versions, doc_updates or doc_state, moves the epoch and tells the collab service", async () => {
    const s = await seedDocPage();
    // Version 1 holds the token in text and in a link; version 2, written while idle, still does.
    const v1 = doc("# Keys", `Token: ${SECRET}`, `[console](https://console.test/?key=${SECRET})`);
    const v2 = doc("# Keys", `Token: ${SECRET}`, `[console](https://console.test/?key=${SECRET})`, "Rotate monthly.");
    await write(s, v1, { baseVersion: null });
    await write(s, v2);
    // The session carries it into the log, types it again in bold, and deletes the plain line.
    await hooks.open(s.pageId);
    await type(s, doc("# Keys", `[console](https://console.test/?key=${SECRET})`, `Old: **${SECRET}**`, "Rotate monthly."), s.userId);
    const before = await rowsHolding(s.pageId, SECRET);
    expect(before).toMatchObject({ versions: 2 });
    expect(before.updates).toBeGreaterThan(0);
    expect((await versionRows(s.pageId)).map((v) => v.credentialFlagged)).toEqual([true, true]);
    const { lastSeq, epoch } = (await stateOf(s.pageId))!;

    const heard: string[] = [];
    const { unlisten } = await pgClient().listen(DOC_CHANNEL, (payload) => {
      if (payload.startsWith(`${s.pageId}:`)) heard.push(payload);
    });
    try {
      const result = await purgeDocText({ actorId: s.userId, organisationId: s.organisationId, pageId: s.pageId, text: SECRET, versions: [1, 2], reason: "token leaked in a doc" });
      expect(result).toEqual({ ok: true, versions: [1, 2], clashesDropped: 0, epoch: epoch + 1 });
      for (let i = 0; i < 100 && heard.length === 0; i++) await new Promise((r) => setTimeout(r, 20));
    } finally {
      await unlisten();
    }

    expect(await rowsHolding(s.pageId, SECRET)).toEqual({ versions: 0, updates: 0, state: 0, clashes: 0, events: 0, receipts: 0, audit: 0 });
    expect((await versionRows(s.pageId)).map((v) => [v.markdown, v.credentialFlagged])).toEqual([
      [v1.replaceAll(SECRET, PURGED), false],
      [v2.replaceAll(SECRET, PURGED), false],
    ]);
    // The live doc reads as before, with the marker where the token was, link and bold included.
    const text = await liveText(s.pageId);
    expect(says(text)).toEqual(says(doc("# Keys", `[console](https://console.test/?key=${PURGED})`, `Old: **${PURGED}**`, "Rotate monthly.")));
    expect(text).toMatch(/console\.test\/\?key=(\[|%5B)removed/);
    // A reader at the old seq is sent back to load, and finds the new epoch.
    expect(heard).toEqual([`${s.pageId}:${lastSeq + 1}`]);
    expect(await readUpdatesAfter(getDb(), s.pageId, lastSeq)).toBeNull();
    expect(await loadDoc(getDb(), s.pageId)).toMatchObject({ epoch: epoch + 1, updates: [], lastSeq: lastSeq + 1, state: "live" });
    expect(await getDb().select().from(audit).where(eq(audit.subjectId, s.pageId))).toMatchObject([
      { action: "purge", actorId: s.userId, subjectKind: "page", reason: "token leaked in a doc", detail: { versions: [1, 2], logRewritten: true, epoch: epoch + 1 } },
    ]);

    // The session carries on from the rewritten log, and its next version holds no token.
    expect(await type(s, doc("# Keys", "Rotate monthly."), s.userId)).toMatchObject({ ok: true });
    await hooks.end(s.pageId, { authorIds: [s.userId] });
    expect(await rowsHolding(s.pageId, SECRET)).toMatchObject({ versions: 0, updates: 0, state: 0 });
    expect((await events(s.pageId, "library.version.created")).length).toBe(3);
  });

  it("keeps a version it was not asked to rewrite, and rewrites the log however it was left", async () => {
    const s = await seedDocPage();
    await write(s, doc("# Notes", `Code: ${SECRET}`), { baseVersion: null });
    await write(s, doc("# Notes", `Code: ${SECRET}`, "More."));
    expect(await purgeDocText({ actorId: s.userId, organisationId: s.organisationId, pageId: s.pageId, text: SECRET, versions: [2], reason: "only the latest" })).toMatchObject({
      ok: true,
      versions: [2],
      epoch: null,
    });
    expect(await rowsHolding(s.pageId, SECRET)).toMatchObject({ versions: 1 });
  });
});
