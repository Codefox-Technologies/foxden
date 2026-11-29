import { describe, expect, it } from "vitest";
import { getDb } from "@/lib/db/client";
import { seedDocPage, type Seeded } from "@/lib/test/factories";
import { openClashes, resolveClash } from "./clash";
import { normalise } from "./merge";
import { purgeDocText, PURGED } from "./purge";
import { createSessionHooks } from "./session";
import { addUser, clashRows, events, latest, liveText, sides, says, stateOf, type, versionRows, write } from "./test-fixtures";
import { pinnableVersion } from "./versions";

// One test per cell of design §6.6's table, named after it: read this file beside the table. Every
// "n/a" cell is an event the machine refuses in that state. Every text is markdown.

const hooks = createSessionHooks();
const doc = (...blocks: string[]) => blocks.join("\n\n");
const V1 = doc("# Apex proposal", "Price: 10.", "Scope: two sites.", "Terms: net 30.");

/** A page with version 1 and nobody in it. */
async function idle(): Promise<Seeded> {
  const s = await seedDocPage();
  expect(await write(s, V1, { baseVersion: null })).toMatchObject({ ok: true, version: 1, outcome: "version" });
  return s;
}

/** A page open on version 1, with `typed` (if any) as the session's unsaved text. */
async function live(typed?: string): Promise<Seeded> {
  const s = await idle();
  await hooks.open(s.pageId);
  if (typed) expect(await type(s, typed, s.userId)).toMatchObject({ ok: true });
  return s;
}

/** A live page whose session changed the price while a write changed it differently: one open clash. */
async function clash(): Promise<Seeded & { clashId: string }> {
  const s = await live(doc("# Apex proposal", "Price: 11.", "Scope: two sites.", "Terms: net 30."));
  const result = await write(s, doc("# Apex proposal", "Price: 12.", "Scope: two sites.", "Terms: net 30."), { baseVersion: 1 });
  expect(result).toMatchObject({ ok: true, version: 2, outcome: "clash" });
  return { ...s, clashId: (result as { clashIds: string[] }).clashIds[0]! };
}

describe("§6.6 Someone opens it", () => {
  it("Idle: Live, base = latest version", async () => {
    const s = await idle();
    await hooks.open(s.pageId);
    expect(await stateOf(s.pageId)).toMatchObject({ state: "live", baseVersion: 1 });
    expect(await liveText(s.pageId)).toBe(normalise(V1));

    // A version written while idle (an outside write makes a version only) is carried into the live doc.
    await hooks.end(s.pageId, { authorIds: [s.userId] });
    const v2 = doc("# Apex proposal", "Price: 10.", "Scope: three sites.", "Terms: net 30.");
    expect(await write(s, v2)).toMatchObject({ ok: true, version: 2, outcome: "version" });
    expect(await liveText(s.pageId)).toBe(normalise(V1));
    await hooks.open(s.pageId);
    expect(await stateOf(s.pageId)).toMatchObject({ state: "live", baseVersion: 2 });
    expect(await liveText(s.pageId)).toBe(normalise(v2));
  });

  it("Live: Joins", async () => {
    const s = await live(doc("# Apex proposal", "Price: 11.", "Scope: two sites.", "Terms: net 30."));
    const before = await stateOf(s.pageId);
    await hooks.open(s.pageId);
    expect(await stateOf(s.pageId)).toMatchObject({ state: "live", baseVersion: 1, lastSeq: before!.lastSeq });
    expect(await liveText(s.pageId)).toBe(doc("# Apex proposal", "Price: 11.", "Scope: two sites.", "Terms: net 30."));
    expect(await latest(s.pageId)).toBe(1);
  });

  it("Clash: Joins, sees the clash", async () => {
    const s = await clash();
    const before = await stateOf(s.pageId);
    await hooks.open(s.pageId);
    expect(await stateOf(s.pageId)).toMatchObject({ state: "clash", baseVersion: 2, lastSeq: before!.lastSeq });
    const open = await openClashes(getDb(), s.pageId);
    expect(open.map((c) => [c.id, sides(c.ranges).live, sides(c.ranges).incoming])).toEqual([[s.clashId, "Price: 11.", "Price: 12."]]);
  });
});

describe("§6.6 An edit", () => {
  it("Idle: n/a, refused", async () => {
    const s = await idle();
    const before = await stateOf(s.pageId);
    expect(await type(s, doc("# Apex proposal", "Price: 99."), s.userId)).toEqual({ ok: false, reason: "idle" });
    expect((await stateOf(s.pageId))!.lastSeq).toBe(before!.lastSeq);
  });

  it("Live: Appended", async () => {
    const s = await live();
    const typed = doc("# Apex proposal", "Price: 11.", "Scope: two sites.", "Terms: net 30.");
    const result = await type(s, typed, s.userId);
    expect(result).toMatchObject({ ok: true, resolvedClashIds: [] });
    expect((result as { seqs: number[] }).seqs.length).toBeGreaterThan(0);
    expect(await liveText(s.pageId)).toBe(typed);
    expect(await stateOf(s.pageId)).toMatchObject({ state: "live", baseVersion: 1 });
  });

  it("Clash: Appended; may resolve a clash", async () => {
    const s = await clash();
    // An edit elsewhere is appended and leaves the clash open.
    const elsewhere = doc("# Apex proposal", "Price: 11.", "Scope: two sites.", "Terms: net 45.");
    expect(await type(s, elsewhere, s.userId)).toMatchObject({ ok: true, resolvedClashIds: [] });
    expect(await liveText(s.pageId)).toBe(elsewhere);
    expect(await stateOf(s.pageId)).toMatchObject({ state: "clash" });

    // Typing the passage into agreement with the write resolves it, and the page is live again.
    expect(await type(s, doc("# Apex proposal", "Price: 12.", "Scope: two sites.", "Terms: net 45."), s.userId)).toMatchObject({
      ok: true,
      resolvedClashIds: [s.clashId],
    });
    expect(await clashRows(s.pageId)).toMatchObject([{ status: "resolved", resolution: "edited", resolvedBy: s.userId }]);
    expect(await stateOf(s.pageId)).toMatchObject({ state: "live", baseVersion: 2 });
  });
});

describe("§6.6 Save, or session end", () => {
  it("Idle: n/a, refused (a save cuts nothing, an end changes nothing)", async () => {
    const s = await idle();
    const before = await stateOf(s.pageId);
    expect(await hooks.save(s.pageId, { authorIds: [s.userId] })).toEqual({ ok: false, reason: "unchanged" });
    await hooks.end(s.pageId, { authorIds: [s.userId] });
    expect(await stateOf(s.pageId)).toEqual(before);
    expect(await latest(s.pageId)).toBe(1);
  });

  it("Live: New version; base moves (a save, with its note and every author)", async () => {
    const s = await live();
    const other = await addUser(s.organisationId);
    await type(s, doc("# Apex proposal", "Price: 11.", "Scope: two sites.", "Terms: net 30."), s.userId);
    const typed = doc("# Apex proposal", "Price: 11.", "Scope: three sites.", "Terms: net 30.");
    await type(s, typed, other);
    expect(await hooks.save(s.pageId, { authorIds: [s.userId, other, s.userId], note: "tightened the price" })).toEqual({ ok: true, version: 2 });
    expect((await versionRows(s.pageId))[1]).toMatchObject({ number: 2, markdown: typed, channel: "editor", note: "tightened the price", authorIds: [s.userId, other] });
    expect(await stateOf(s.pageId)).toMatchObject({ state: "live", baseVersion: 2 });
    // Nothing new since: a second save has nothing to save.
    expect(await hooks.save(s.pageId, { authorIds: [s.userId] })).toEqual({ ok: false, reason: "unchanged" });
  });

  it("Live: New version; base moves (the session ends, and the page is idle)", async () => {
    const s = await live();
    const typed = doc("# Apex proposal", "Price: 11.", "Scope: two sites.", "Terms: net 30.");
    await type(s, typed, s.userId);
    await hooks.end(s.pageId, { authorIds: [s.userId] });
    expect(await latest(s.pageId)).toBe(2);
    expect(await stateOf(s.pageId)).toMatchObject({ state: "idle", baseVersion: 2 });
    expect(await events(s.pageId, "library.version.created")).toHaveLength(2);

    // A session that changed nothing ends without a version.
    await hooks.open(s.pageId);
    await hooks.end(s.pageId, { authorIds: [s.userId] });
    expect(await latest(s.pageId)).toBe(2);
  });

  it("Clash: Refused until resolved; the page's editors are notified", async () => {
    const s = await clash();
    expect(await hooks.save(s.pageId, { authorIds: [s.userId] })).toEqual({ ok: false, reason: "clash" });
    await hooks.end(s.pageId, { authorIds: [s.userId] });
    await hooks.end(s.pageId, { authorIds: [s.userId] });
    expect(await stateOf(s.pageId)).toMatchObject({ state: "clash", baseVersion: 2 });
    expect(await latest(s.pageId)).toBe(2);
    // Told once per clash, however often a save or an end is refused.
    expect(await events(s.pageId, "library.clash.unsaved")).toMatchObject([{ payload: { pageId: s.pageId, version: 2, refused: "save" } }]);
  });
});

describe("§6.6 Outside write (MCP, sync, import, restore, accepted proposal)", () => {
  it("Idle: New version", async () => {
    const s = await idle();
    const before = await stateOf(s.pageId);
    const v2 = doc("# Apex proposal", "Price: 12.", "Scope: two sites.", "Terms: net 30.");
    expect(await write(s, v2, { channel: "sync" })).toEqual({ ok: true, pageId: s.pageId, version: 2, outcome: "version", clashIds: [], credentialFlagged: false, replayed: false });
    expect((await versionRows(s.pageId))[1]).toMatchObject({ markdown: v2, channel: "sync", authorIds: [s.userId] });
    // The log is untouched while idle: the next open carries the version in.
    expect(await stateOf(s.pageId)).toEqual(before);
    expect((await events(s.pageId, "library.version.created")).map((e) => e.payload.version)).toEqual([1, 2]);
  });

  it("Live: Clean merge: new version, live doc updated, base moves", async () => {
    const typed = doc("# Apex proposal", "Price: 11.", "Scope: two sites.", "Terms: net 30.");
    const s = await live(typed);
    const incoming = doc("# Apex proposal", "Price: 10.", "Scope: two sites.", "Terms: net 45.");
    expect(await write(s, incoming, { baseVersion: 1 })).toMatchObject({ ok: true, version: 2, outcome: "merged", clashIds: [] });
    expect((await versionRows(s.pageId))[1]!.markdown).toBe(incoming);
    expect(await liveText(s.pageId)).toBe(doc("# Apex proposal", "Price: 11.", "Scope: two sites.", "Terms: net 45."));
    expect(await stateOf(s.pageId)).toMatchObject({ state: "live", baseVersion: 2 });
    // The session's own change is still unsaved, now against the new base.
    expect(await hooks.save(s.pageId, { authorIds: [s.userId] })).toEqual({ ok: true, version: 3 });
  });

  it("Live: Otherwise the incoming text becomes a new version, the base moves to it, and the clashing passages are held in clashes and shown both ways: Clash", async () => {
    const s = await clash();
    const incoming = doc("# Apex proposal", "Price: 12.", "Scope: two sites.", "Terms: net 30.");
    expect((await versionRows(s.pageId))[1]!.markdown).toBe(incoming);
    expect(await stateOf(s.pageId)).toMatchObject({ state: "clash", baseVersion: 2 });
    // The live doc keeps the live side; the incoming side is held in the clash.
    expect(await liveText(s.pageId)).toBe(doc("# Apex proposal", "Price: 11.", "Scope: two sites.", "Terms: net 30."));
    const rows = await clashRows(s.pageId);
    expect(rows).toMatchObject([{ id: s.clashId, status: "open", baseVersion: 1, incomingVersion: 2, ranges: { live: { from: 1, to: 2 } } }]);
    expect(sides(rows[0]!.ranges)).toEqual({ base: "Price: 10.", live: "Price: 11.", incoming: "Price: 12." });
    expect(await events(s.pageId, "library.clash.opened")).toMatchObject([{ payload: { incomingVersion: 2, clashIds: [s.clashId] } }]);
  });

  it("Clash: Refused with a retryable 'unresolved clash' answer and the current state", async () => {
    const s = await clash();
    const result = await write(s, doc("# Apex proposal", "Price: 13."), { baseVersion: 2 });
    expect(result).toMatchObject({ ok: false, reason: "clash", retryable: true, currentVersion: 2, openClashes: 1 });
    expect(await latest(s.pageId)).toBe(2);
  });
});

describe("§6.6 Pin to a room or share link", () => {
  it("Idle: Pins the latest version", async () => {
    const s = await idle();
    expect(await pinnableVersion(getDb(), s.pageId, { authorIds: [s.userId] })).toBe(1);
    expect(await latest(s.pageId)).toBe(1);
  });

  it("Live: Cuts a version first, then pins it", async () => {
    const typed = doc("# Apex proposal", "Price: 11.", "Scope: two sites.", "Terms: net 30.");
    const s = await live(typed);
    expect(await pinnableVersion(getDb(), s.pageId, { authorIds: [s.userId] })).toBe(2);
    expect((await versionRows(s.pageId))[1]!.markdown).toBe(typed);
    expect(await stateOf(s.pageId)).toMatchObject({ state: "live", baseVersion: 2 });
  });

  it("Clash: Pins the latest version; the unsaved session is never pinned", async () => {
    const s = await clash();
    expect(await pinnableVersion(getDb(), s.pageId, { authorIds: [s.userId] })).toBe(2);
    expect(await latest(s.pageId)).toBe(2);
    expect((await versionRows(s.pageId))[1]!.markdown).not.toContain("Price: 11.");
  });
});

describe("§6.6 Purge", () => {
  const secret = "Code word: TANGERINE-41";

  it("Idle: Allowed (managers)", async () => {
    const s = await seedDocPage();
    await write(s, doc("# Notes", secret), { baseVersion: null });
    expect(await purgeDocText({ actorId: s.userId, organisationId: s.organisationId, pageId: s.pageId, text: "TANGERINE-41", versions: [1], reason: "leaked" })).toMatchObject({
      ok: true,
      versions: [1],
    });
    expect((await versionRows(s.pageId))[0]!.markdown).toBe(doc("# Notes", `Code word: ${PURGED}`));
    expect(await stateOf(s.pageId)).toMatchObject({ state: "idle" });
  });

  it("Live: Allowed; the session is rewritten", async () => {
    const s = await live(doc("# Apex proposal", "Price: 10.", secret, "Terms: net 30."));
    const before = await stateOf(s.pageId);
    expect(await purgeDocText({ actorId: s.userId, organisationId: s.organisationId, pageId: s.pageId, text: "TANGERINE-41", versions: [1], reason: "leaked" })).toMatchObject({
      ok: true,
      epoch: before!.epoch + 1,
    });
    expect(says(await liveText(s.pageId))).toEqual(says(doc("# Apex proposal", "Price: 10.", `Code word: ${PURGED}`, "Terms: net 30.")));
    expect(await stateOf(s.pageId)).toMatchObject({ state: "live", baseVersion: 1, epoch: before!.epoch + 1 });
  });

  it("Clash: Allowed; clashes on purged text are dropped", async () => {
    // Two clashes: one on the price, one on terms where the write leaked a code word.
    const s = await live(doc("# Apex proposal", "Price: 11.", "Scope: two sites.", "Terms: net 15."));
    const result = await write(s, doc("# Apex proposal", "Price: 12.", "Scope: two sites.", `Terms: net 45. ${secret}`), { baseVersion: 1 });
    expect(result).toMatchObject({ ok: true, outcome: "clash", clashIds: [expect.any(String), expect.any(String)] });
    const purge = (text: string) => purgeDocText({ actorId: s.userId, organisationId: s.organisationId, pageId: s.pageId, text, versions: [2], reason: "leaked" });

    expect(await purge("TANGERINE-41")).toMatchObject({ ok: true, versions: [2], clashesDropped: 1 });
    expect((await clashRows(s.pageId)).map((c) => sides(c.ranges).live)).toEqual(["Price: 11."]);
    expect((await stateOf(s.pageId))!.state).toBe("clash");

    // Dropping the last open clash leaves the page live.
    expect(await purge("Price: 12.")).toMatchObject({ ok: true, clashesDropped: 1 });
    expect(await stateOf(s.pageId)).toMatchObject({ state: "live", baseVersion: 2 });
  });
});

describe("§6.6 Last clash resolved", () => {
  it("Idle: n/a, refused", async () => {
    const s = await clash();
    await resolveClash({ actor: { id: s.userId, kind: "person" }, organisationId: s.organisationId, clashId: s.clashId, choice: "live" });
    await hooks.end(s.pageId, { authorIds: [s.userId] });
    expect((await stateOf(s.pageId))!.state).toBe("idle");
    expect(await resolveClash({ actor: { id: s.userId, kind: "person" }, organisationId: s.organisationId, clashId: s.clashId, choice: "incoming" })).toMatchObject({
      ok: false,
      reason: "no-open-clash",
    });
    expect((await stateOf(s.pageId))!.state).toBe("idle");
  });

  it("Live: n/a, refused", async () => {
    const s = await clash();
    await resolveClash({ actor: { id: s.userId, kind: "person" }, organisationId: s.organisationId, clashId: s.clashId, choice: "live" });
    const before = await stateOf(s.pageId);
    expect(before!.state).toBe("live");
    expect(await resolveClash({ actor: { id: s.userId, kind: "person" }, organisationId: s.organisationId, clashId: s.clashId, choice: "incoming" })).toMatchObject({
      ok: false,
      reason: "no-open-clash",
    });
    expect(await stateOf(s.pageId)).toEqual(before);
  });

  it("Clash: Back to Live", async () => {
    // Two clashes, the price and the terms, with the scope untouched between them.
    const s = await live(doc("# Apex proposal", "Price: 11.", "Scope: two sites.", "Terms: net 15."));
    const result = await write(s, doc("# Apex proposal", "Price: 12.", "Scope: two sites.", "Terms: net 45."), { baseVersion: 1 });
    const [price, terms] = (result as { clashIds: string[] }).clashIds;
    expect(terms).toBeDefined();
    const actor = { id: s.userId, kind: "person" as const };

    // Someone keeps typing elsewhere while the clash is open; the anchors move with the text.
    await type(s, doc("# Apex proposal", "Intro.", "Price: 11.", "Scope: two sites.", "Terms: net 15."), s.userId);

    expect(await resolveClash({ actor, organisationId: s.organisationId, clashId: price!, choice: "incoming" })).toEqual({ ok: true, resolution: "incoming", remaining: 1 });
    expect((await stateOf(s.pageId))!.state).toBe("clash");
    expect(await liveText(s.pageId)).toBe(doc("# Apex proposal", "Intro.", "Price: 12.", "Scope: two sites.", "Terms: net 15."));

    expect(await resolveClash({ actor, organisationId: s.organisationId, clashId: terms!, choice: { markdown: "Terms: net 30, agreed." } })).toEqual({
      ok: true,
      resolution: "edited",
      remaining: 0,
    });
    expect(await stateOf(s.pageId)).toMatchObject({ state: "live", baseVersion: 2 });
    expect(await liveText(s.pageId)).toBe(doc("# Apex proposal", "Intro.", "Price: 12.", "Scope: two sites.", "Terms: net 30, agreed."));
    // And the session can be saved again.
    expect(await hooks.save(s.pageId, { authorIds: [s.userId] })).toEqual({ ok: true, version: 3 });
  });
});
