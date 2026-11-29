import { eq, sql } from "drizzle-orm";
import { randomId } from "@codefox/shared/ids/index.ts";
import * as Y from "yjs";
import { describe, expect, it } from "vitest";
import { getDb } from "@/lib/db/client";
import { appendUpdates, loadDoc } from "@/lib/doc/log";
import { docUpdates, pages, users, writeReceipts } from "@/lib/db/schema";
import { dbRefusal } from "@/lib/test/db-error";
import { seedDocPage, type Seeded } from "@/lib/test/factories";
import { pageAccess } from "./access";
import { resolveClash } from "./clash";
import { normalise } from "./merge";
import { createSessionHooks } from "./session";
import {
  addPage,
  addPersonalSpace,
  addSpace,
  addUser,
  clashRows,
  editLive,
  edits,
  emptyParagraph,
  events,
  latest,
  liveText,
  rebuild,
  says,
  stateOf,
  type,
  versionRows,
  write,
} from "./test-fixtures";
import { nameVersion } from "./versions";
import { restoreVersion, writePage, type WriteInput } from "./write";
import { aiSuggestsIn } from "@/lib/test/space-types";

const hooks = createSessionHooks();
const doc = (...blocks: string[]) => blocks.join("\n\n");
const V1 = doc("# Apex proposal", "Price: 10.", "Scope: two sites.", "Terms: net 30.");
const TOKEN = "ghp_Q7v2Kx9LmZ4pR8tY3wN6bJ1cH5dF0gSaEe2U"; // a GitHub token's shape, flagged by the shared scanner

/** An MCP write by `actorId` (a person's own key, or an agent identity) to a fresh page in `spaceId`. */
async function mcpWrite(s: Seeded, actor: { id: string; kind: "person" | "agent" }, spaceId: string, over: Partial<WriteInput> = {}) {
  const pageId = await addPage(s.organisationId, spaceId);
  return writePage({ actor, organisationId: s.organisationId, pageId, baseVersion: null, markdown: "# Deck notes", channel: "mcp", idempotencyKey: randomId(), mcpSessionId: "mcp_1", ...over });
}

describe("who may write: the space rights and the AI rule (§8.2, §8.3, §12)", () => {
  it("lands a person's own Claude in their personal space and in an AI-direct space, and refuses elsewhere a write that cannot be a proposal", async () => {
    const s = await seedDocPage();
    await aiSuggestsIn(s.organisationId); // where AI only proposes: a type that says suggest (0049)
    const person = { id: await addUser(s.organisationId), kind: "person" as const };
    const own = await addPersonalSpace(s.organisationId, person.id);
    const team = await addSpace(s.organisationId, { members: [[person.id, "edit"]] });
    const direct = await addSpace(s.organisationId, { aiWritesDirectly: true, members: [[person.id, "edit"]] });

    expect(await mcpWrite(s, person, own)).toMatchObject({ ok: true, version: 1 });
    expect(await mcpWrite(s, person, direct)).toMatchObject({ ok: true, version: 1 });
    const refused = await mcpWrite(s, person, team);
    expect(refused).toMatchObject({ ok: false, reason: "proposals-only" });
    // Proposals are built (phase 3): the refusal says why this one cannot be one, and promises nothing for later.
    expect((refused as { message: string }).message).toMatch(/proposals for a person to review, and this write cannot be one: a proposal changes a doc that already has a version/);
    expect((refused as { message: string }).message).not.toMatch(/later phase|not available yet/);
    // The same person, writing as themselves through another door, edits the team space.
    expect(await mcpWrite(s, person, team, { channel: "import", mcpSessionId: null })).toMatchObject({ ok: true });
    // An MCP session makes it an AI write whatever channel it names.
    expect(await mcpWrite(s, person, team, { channel: "restore" })).toMatchObject({ ok: false, reason: "proposals-only" });
  });

  it("holds an agent identity to the same rule: its own personal space and AI-direct spaces only", async () => {
    const s = await seedDocPage();
    await aiSuggestsIn(s.organisationId); // where AI only proposes: a type that says suggest (0049)
    const agent = { id: await addUser(s.organisationId, { kind: "agent", ownerUserId: s.userId }), kind: "agent" as const };
    const own = await addSpace(s.organisationId, { kind: "personal", ownerId: agent.id, members: [[agent.id, "manage"], [s.userId, "manage"]] });
    const team = await addSpace(s.organisationId, { members: [[agent.id, "edit"]] });
    const direct = await addSpace(s.organisationId, { aiWritesDirectly: true, members: [[agent.id, "edit"]] });

    expect(await mcpWrite(s, agent, own)).toMatchObject({ ok: true });
    expect(await mcpWrite(s, agent, direct)).toMatchObject({ ok: true });
    expect(await mcpWrite(s, agent, team)).toMatchObject({ ok: false, reason: "proposals-only" });
    // The owner's personal space is not the agent's.
    const ownersOwn = await addPersonalSpace(s.organisationId, s.userId);
    expect(await mcpWrite(s, agent, ownersOwn)).toMatchObject({ ok: false, reason: "not-found" });
  });

  it("lets an agent manager keep writing, as an editor only, in a space that has lost its last human manager", async () => {
    const s = await seedDocPage();
    const human = await addUser(s.organisationId);
    const agent = { id: await addUser(s.organisationId, { kind: "agent", ownerUserId: human }), kind: "agent" as const };
    const direct = await addSpace(s.organisationId, { aiWritesDirectly: true, members: [[agent.id, "manage"], [human, "manage"]] });
    const pageId = await addPage(s.organisationId, direct);
    const access = () => pageAccess(getDb(), { organisationId: s.organisationId, actor: agent, pageId });

    expect((await access())!.right).toBe("manage");
    await getDb().update(users).set({ deactivatedAt: new Date() }).where(eq(users.id, human));
    expect((await access())!.right).toBe("edit");
    expect(await mcpWrite(s, agent, direct)).toMatchObject({ ok: true, version: 1 });
  });

  it("refuses a reader, saying they can read the page", async () => {
    const s = await seedDocPage();
    const reader = await addUser(s.organisationId); // no row: an org space gives read
    await write(s, V1, { baseVersion: null });
    const result = await write({ ...s, userId: reader }, doc("# Apex proposal", "Price: 99."));
    expect(result).toMatchObject({ ok: false, reason: "forbidden" });
    expect(await latest(s.pageId)).toBe(1);
  });

  it("refuses to write text into a file page", async () => {
    const s = await seedDocPage();
    const filePage = await addPage(s.organisationId, s.spaceId, "file");
    expect(await write({ ...s, pageId: filePage }, "text")).toMatchObject({ ok: false, reason: "not-a-doc" });
  });
});

describe("a page the actor cannot read is answered exactly as a missing page (§7.5)", () => {
  it("for a private space, someone else's personal space, another organisation, the trash, a deactivated or misdescribed actor", async () => {
    const s = await seedDocPage();
    const other = await seedDocPage();
    const outsider = await addUser(s.organisationId);
    const gone = await addUser(s.organisationId);
    await getDb().update(users).set({ deactivatedAt: new Date() }).where(eq(users.id, gone));

    const privatePage = await addPage(s.organisationId, await addSpace(s.organisationId, { visibility: "private", members: [[s.userId, "manage"]] }));
    const theirsPage = await addPage(s.organisationId, await addPersonalSpace(s.organisationId, s.userId));
    const trashedPage = await addPage(s.organisationId, s.spaceId);
    await getDb().update(pages).set({ trashedAt: new Date() }).where(eq(pages.id, trashedPage));
    for (const pageId of [privatePage, theirsPage, other.pageId]) {
      await write({ ...s, pageId, organisationId: pageId === other.pageId ? other.organisationId : s.organisationId, userId: pageId === other.pageId ? other.userId : s.userId }, V1, {
        baseVersion: null,
      });
    }

    const missing = await write({ ...s, userId: outsider, pageId: "pge_doesnotexist0" }, V1, { baseVersion: null });
    expect(missing).toEqual({ ok: false, reason: "not-found", message: expect.any(String) });
    const cases: Array<[string, Partial<WriteInput> & { pageId: string }]> = [
      ["a private space", { pageId: privatePage, actor: { id: outsider, kind: "person" } }],
      ["someone else's personal space", { pageId: theirsPage, actor: { id: outsider, kind: "person" } }],
      ["another organisation's page", { pageId: other.pageId, actor: { id: outsider, kind: "person" } }],
      ["a trashed page", { pageId: trashedPage, actor: { id: s.userId, kind: "person" } }],
      ["a deactivated actor", { pageId: s.pageId, actor: { id: gone, kind: "person" } }],
      ["an actor who is not the kind the caller says", { pageId: s.pageId, actor: { id: s.userId, kind: "agent" } }],
    ];
    for (const [what, over] of cases) {
      for (const baseVersion of [null, 1, 7]) {
        expect(await write({ ...s, pageId: over.pageId }, doc("# Changed"), { ...over, baseVersion }), what).toEqual(missing);
      }
      expect(
        await restoreVersion({ actor: over.actor!, organisationId: s.organisationId, pageId: over.pageId, version: 1, baseVersion: 1, idempotencyKey: randomId() }),
        what,
      ).toEqual(missing);
      expect(await nameVersion({ actor: over.actor!, organisationId: s.organisationId, pageId: over.pageId, version: 1, name: "x" }), what).toEqual({ ok: false, reason: "not-found" });
    }
    // Nothing was written, not even the page's lock row.
    expect(await stateOf(trashedPage)).toBeUndefined();
    expect(await latest(privatePage)).toBe(1);
  });

  it("for a clash on a page the actor cannot read", async () => {
    const seeded = await seedDocPage();
    const s = { ...seeded, pageId: await addPage(seeded.organisationId, await addSpace(seeded.organisationId, { visibility: "private", members: [[seeded.userId, "manage"]] })) };
    await write(s, V1, { baseVersion: null });
    await hooks.open(s.pageId);
    await type(s, doc("# Apex proposal", "Price: 11.", "Scope: two sites.", "Terms: net 30."), s.userId);
    const { clashIds } = (await write(s, doc("# Apex proposal", "Price: 12.", "Scope: two sites.", "Terms: net 30."), { baseVersion: 1 })) as { clashIds: string[] };
    const outsider = await addUser(s.organisationId);
    const asOutsider = (clashId: string) => resolveClash({ actor: { id: outsider, kind: "person" }, organisationId: s.organisationId, clashId, choice: "incoming" });
    expect(await asOutsider(clashIds[0]!)).toEqual(await asOutsider("clh_doesnotexist00"));
    expect((await clashRows(s.pageId))[0]!.status).toBe("open");
  });
});

describe("the base version (§6.5 point 2, §12)", () => {
  it("refuses a stale base with the current version, and applies nothing", async () => {
    const s = await seedDocPage();
    expect(await write(s, V1, { baseVersion: 3 })).toMatchObject({ ok: false, reason: "stale-base", currentVersion: null });
    await write(s, V1, { baseVersion: null });
    await write(s, doc("# Apex proposal", "Price: 12."), { baseVersion: 1 });
    expect(await write(s, doc("# Old"), { baseVersion: 1 })).toMatchObject({ ok: false, reason: "stale-base", currentVersion: 2, message: expect.stringMatching(/version 2/) });
    expect(await write(s, doc("# Old"), { baseVersion: null })).toMatchObject({ ok: false, reason: "stale-base", currentVersion: 2 });
    expect(await latest(s.pageId)).toBe(2);
  });
});

describe("idempotency (§12)", () => {
  it("replays a retried write and never applies it twice", async () => {
    const s = await seedDocPage();
    const input = { baseVersion: null, idempotencyKey: "retry-me" };
    const first = await write(s, V1, input);
    expect(first).toMatchObject({ ok: true, version: 1, replayed: false });
    expect(await write(s, V1, input)).toEqual({ ...first, replayed: true });
    expect(await latest(s.pageId)).toBe(1);
    expect(await events(s.pageId, "library.version.created")).toHaveLength(1);
  });

  it("refuses the same key on a different write, to this page or another", async () => {
    const s = await seedDocPage();
    await write(s, V1, { baseVersion: null, idempotencyKey: "k1" });
    expect(await write(s, doc("# Other"), { baseVersion: 1, idempotencyKey: "k1" })).toMatchObject({ ok: false, reason: "idempotency-key-reused" });
    const second = await addPage(s.organisationId, s.spaceId);
    expect(await write({ ...s, pageId: second }, V1, { baseVersion: null, idempotencyKey: "k1" })).toMatchObject({ ok: false, reason: "idempotency-key-reused" });
    // A key is the actor's own: someone else may use the same one.
    const colleague = await addUser(s.organisationId);
    await getDb().execute(sql`INSERT INTO space_members (organisation_id, space_id, user_id, space_right) VALUES (${s.organisationId}, ${s.spaceId}, ${colleague}, 'edit')`);
    expect(await write({ ...s, pageId: second, userId: colleague }, V1, { baseVersion: null, idempotencyKey: "k1" })).toMatchObject({ ok: true });
    expect(await latest(second)).toBe(1);
  });

  it("keeps no refusal: a write refused in clash succeeds when retried with its key once the clash is resolved", async () => {
    const s = await seedDocPage();
    await write(s, V1, { baseVersion: null });
    await hooks.open(s.pageId);
    await type(s, doc("# Apex proposal", "Price: 11.", "Scope: two sites.", "Terms: net 30."), s.userId);
    const { clashIds } = (await write(s, doc("# Apex proposal", "Price: 12.", "Scope: two sites.", "Terms: net 30."), { baseVersion: 1 })) as { clashIds: string[] };

    const retried = { baseVersion: 2, idempotencyKey: "after-the-clash" };
    const next = doc("# Apex proposal", "Price: 11.", "Scope: two sites.", "Terms: net 45.");
    expect(await write(s, next, retried)).toMatchObject({ ok: false, reason: "clash", retryable: true });
    await resolveClash({ actor: { id: s.userId, kind: "person" }, organisationId: s.organisationId, clashId: clashIds[0]!, choice: "live" });
    expect(await write(s, next, retried)).toMatchObject({ ok: true, version: 3, outcome: "merged", replayed: false });
  });

  it("answers a retry storm with one version, and the same answer every time", async () => {
    const s = await seedDocPage();
    await write(s, V1, { baseVersion: null });
    const results = await Promise.all(Array.from({ length: 20 }, () => write(s, doc("# Apex proposal", "Price: 12."), { baseVersion: 1, idempotencyKey: "storm" })));
    expect(results.every((r) => r.ok && r.version === 2)).toBe(true);
    expect(results.filter((r) => r.ok && !r.replayed)).toHaveLength(1);
    expect(await latest(s.pageId)).toBe(2);
    expect(await getDb().select().from(writeReceipts).where(eq(writeReceipts.pageId, s.pageId))).toHaveLength(2);
  });
});

describe("concurrency (§6.5 point 1)", () => {
  it("applies one of two racing writes on the same base, and refuses the other with the winner's version", async () => {
    const s = await seedDocPage();
    await write(s, V1, { baseVersion: null });
    const [a, b] = await Promise.all([write(s, doc("# A wins"), { baseVersion: 1 }), write(s, doc("# B wins"), { baseVersion: 1 })]);
    const applied = [a, b].filter((r) => r.ok);
    expect(applied).toHaveLength(1);
    expect([a, b].find((r) => !r.ok)).toMatchObject({ ok: false, reason: "stale-base", currentVersion: 2 });
    expect(await latest(s.pageId)).toBe(2);
  });

  it("keeps every edit when an outside write races the collab service's appends", async () => {
    const s = await seedDocPage();
    await write(s, V1, { baseVersion: null });
    await hooks.open(s.pageId);
    // A browser types into the price, one keystroke at a time, each appended from its own transaction
    // (as the collab service does), while an outside write changes the terms.
    const browser = rebuild(await loadDoc(getDb(), s.pageId));
    const keystrokes = ["Price: 1", "Price: 11", "Price: 11.", "Price: 11.5", "Price: 11.50", "Price: 11.50."];
    const typing = (async () => {
      for (const price of keystrokes) {
        const updates = edits(browser, doc("# Apex proposal", price, "Scope: two sites.", "Terms: net 30."));
        await getDb().transaction((tx) => appendUpdates(tx, { organisationId: s.organisationId, pageId: s.pageId, updates, authorId: s.userId }));
      }
    })();
    const writing = write(s, doc("# Apex proposal", "Price: 10.", "Scope: two sites.", "Terms: net 45."), { baseVersion: 1 });
    const [, result] = await Promise.all([typing, writing]);

    expect(result).toMatchObject({ ok: true, version: 2, outcome: "merged" });
    expect(await liveText(s.pageId)).toBe(doc("# Apex proposal", "Price: 11.50.", "Scope: two sites.", "Terms: net 45."));
    const seqs = (await getDb().select({ seq: docUpdates.seq }).from(docUpdates).where(eq(docUpdates.pageId, s.pageId))).map((r) => r.seq).sort((x, y) => x - y);
    expect(seqs).toEqual(Array.from({ length: seqs.length }, (_, i) => i + 1));
    expect(await stateOf(s.pageId)).toMatchObject({ state: "live", baseVersion: 2, lastSeq: seqs.length });
  });
});

describe("empty paragraphs: markdown cannot hold them, so they are no blocks", () => {
  /** The live doc's blocks as text, empty paragraphs and the doc's tail aside. */
  const liveSays = async (pageId: string) => says(await liveText(pageId));
  /** Replaces a top-level block's whole text in the browser's copy, as typing over it would. */
  const retype = (fragment: Y.XmlFragment, from: string, to: string) => {
    for (const el of fragment.toArray()) {
      for (const t of (el as Y.XmlElement).toArray()) {
        if (t instanceof Y.XmlText && t.toString() === from) {
          t.delete(0, t.length);
          t.insert(0, to);
        }
      }
    }
  };

  it("lets a live doc with empty paragraphs before, between and after its blocks merge cleanly with an outside write", async () => {
    const s = await seedDocPage();
    await write(s, V1, { baseVersion: null }); // no newline at the end: its last block remembers that
    await hooks.open(s.pageId);
    await type(s, doc("# Apex proposal", "Price: 11.", "Scope: two sites.", "Terms: net 30."), s.userId);
    await editLive(s, s.userId, (f) => {
      f.insert(f.length, [emptyParagraph()]);
      f.insert(3, [emptyParagraph(), emptyParagraph()]);
      f.insert(1, [emptyParagraph()]);
      f.insert(0, [emptyParagraph()]);
    });
    expect(await liveSays(s.pageId)).toEqual(["Apex proposal", "Price: 11.", "Scope: two sites.", "Terms: net 30."]);

    const result = await write(s, doc("# Apex proposal", "Price: 10.", "Scope: two sites.", "Terms: net 45.", "Signed."), { baseVersion: 1 });
    expect(result).toMatchObject({ ok: true, version: 2, outcome: "merged", clashIds: [] });
    expect(await liveSays(s.pageId)).toEqual(["Apex proposal", "Price: 11.", "Scope: two sites.", "Terms: net 45.", "Signed."]);
    // And a session whose only change since is an empty paragraph has nothing new to save.
    expect(await hooks.save(s.pageId, { authorIds: [s.userId] })).toEqual({ ok: true, version: 3 });
    await editLive(s, s.userId, (f) => f.insert(2, [emptyParagraph()]));
    expect(await hooks.save(s.pageId, { authorIds: [s.userId] })).toEqual({ ok: false, reason: "unchanged" });
  });

  /** A live page with two clashes (the price, then the terms) and empty paragraphs typed above, between and below them. */
  async function clashAmongEmptyParagraphs() {
    const s = await seedDocPage();
    await write(s, V1, { baseVersion: null });
    await hooks.open(s.pageId);
    await type(s, doc("# Apex proposal", "Price: 11.", "Scope: two sites.", "Terms: net 15."), s.userId);
    const { clashIds } = (await write(s, doc("# Apex proposal", "Price: 12.", "Scope: two sites.", "Terms: net 45."), { baseVersion: 1 })) as { clashIds: string[] };
    expect(clashIds).toHaveLength(2);
    await editLive(s, s.userId, (f) => {
      f.insert(2, [emptyParagraph()]); // between the two passages
      f.insert(1, [emptyParagraph(), emptyParagraph()]); // just above the first
      f.insert(0, [emptyParagraph()]);
    });
    return { s, price: clashIds[0]!, terms: clashIds[1]!, actor: { id: s.userId, kind: "person" as const } };
  }

  it("resolves each clash onto its own passage when empty paragraphs are typed around it", async () => {
    const { s, price, terms, actor } = await clashAmongEmptyParagraphs();
    // Typed into agreement with empty paragraphs above it, the price resolves itself.
    expect(await editLive(s, s.userId, (f) => retype(f, "Price: 11.", "Price: 12."))).toMatchObject({ ok: true, resolvedClashIds: [price] });
    expect(await resolveClash({ actor, organisationId: s.organisationId, clashId: terms, choice: "incoming" })).toEqual({ ok: true, resolution: "incoming", remaining: 0 });
    expect(await liveSays(s.pageId)).toEqual(["Apex proposal", "Price: 12.", "Scope: two sites.", "Terms: net 45."]);
    expect(await stateOf(s.pageId)).toMatchObject({ state: "live", baseVersion: 2 });
  });

  // With empty paragraphs in the live doc, applying a resolution must keep every unchanged block's
  // Yjs element (the codec keeps empty paragraphs in place), or the other clash's passage would
  // collapse to a point and "incoming" would insert instead of replace.
  it("keeps a clash's passage when another clash's resolution is applied around empty paragraphs (codec)", async () => {
    const { s, price, terms, actor } = await clashAmongEmptyParagraphs();
    await resolveClash({ actor, organisationId: s.organisationId, clashId: terms, choice: "incoming" });
    expect(await editLive(s, s.userId, (f) => retype(f, "Price: 11.", "Price: 12."))).toMatchObject({ ok: true, resolvedClashIds: [price] });
  });
});

describe("atomicity: a failure at any step inside the write leaves nothing applied (§6.5 point 3)", () => {
  // Each step is failed by a trigger scoped to the one page, so the failure is the database's own.
  const steps: Array<[string, string, string]> = [
    ["the version", "versions", "BEFORE INSERT"],
    ["the version-created event", "job_outbox", "BEFORE INSERT"],
    ["the credential flag's event", "job_outbox", "BEFORE INSERT"],
    ["the Yjs update into the live doc", "doc_updates", "BEFORE INSERT"],
    ["the clash records", "clashes", "BEFORE INSERT"],
    ["the clash-opened event", "job_outbox", "BEFORE INSERT"],
    ["the new base", "doc_state", "BEFORE UPDATE"],
    ["the receipt", "write_receipts", "BEFORE INSERT"],
  ];
  const condition = (step: string, pageId: string) =>
    ({
      "the version-created event": `NEW.kind = 'library.version.created' AND NEW.payload->>'pageId' = '${pageId}'`,
      "the credential flag's event": `NEW.kind = 'library.credential.flagged' AND NEW.payload->>'pageId' = '${pageId}'`,
      "the clash-opened event": `NEW.kind = 'library.clash.opened' AND NEW.payload->>'pageId' = '${pageId}'`,
      "the new base": `NEW.page_id = '${pageId}' AND NEW.base_version IS DISTINCT FROM OLD.base_version`,
    })[step] ?? `NEW.page_id = '${pageId}'`;

  async function everything(pageId: string) {
    return {
      versions: await versionRows(pageId),
      state: await stateOf(pageId),
      updates: await getDb().select().from(docUpdates).where(eq(docUpdates.pageId, pageId)),
      clashes: await clashRows(pageId),
      events: await events(pageId),
      receipts: await getDb().select().from(writeReceipts).where(eq(writeReceipts.pageId, pageId)),
    };
  }

  for (const [step, table, timing] of steps) {
    it(`at ${step}`, async () => {
      const s = await seedDocPage();
      await write(s, V1, { baseVersion: null });
      await hooks.open(s.pageId);
      await type(s, doc("# Apex proposal", "Price: 11.", "Scope: two sites.", "Terms: net 30."), s.userId);
      const before = await everything(s.pageId);
      // A write that does everything: a version holding a credential, merged into a live doc, with a clash.
      const input = { baseVersion: 1, idempotencyKey: "atomic" };
      const incoming = doc("# Apex proposal", "Price: 12.", "Scope: two sites.", `Terms: net 30. token = ${TOKEN}`);

      await getDb().execute(sql.raw(`CREATE OR REPLACE FUNCTION library_test_fail() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'injected failure'; END $$ LANGUAGE plpgsql`));
      await getDb().execute(sql.raw(`CREATE TRIGGER library_test_fail_trg ${timing} ON ${table} FOR EACH ROW WHEN (${condition(step, s.pageId)}) EXECUTE FUNCTION library_test_fail()`));
      try {
        await expect(write(s, incoming, input)).rejects.toSatisfy(dbRefusal(/injected failure/));
      } finally {
        await getDb().execute(sql.raw(`DROP TRIGGER library_test_fail_trg ON ${table}`));
      }
      expect(await everything(s.pageId)).toEqual(before);

      // The same call, retried, applies in full: the step was on the write's path.
      expect(await write(s, incoming, input)).toMatchObject({ ok: true, outcome: "clash", credentialFlagged: true, replayed: false });
    });
  }
});

describe("versions", () => {
  it("saves and flags a version holding a credential, and says where without saying what (§16.4)", async () => {
    const s = await seedDocPage();
    expect(await write(s, doc("# Setup", `token = ${TOKEN}`), { baseVersion: null })).toMatchObject({ ok: true, credentialFlagged: true });
    expect((await versionRows(s.pageId))[0]).toMatchObject({ credentialFlagged: true });
    const [flagged] = await events(s.pageId, "library.credential.flagged");
    expect(flagged!.payload).toMatchObject({ version: 1, hits: expect.arrayContaining([{ kind: "github-token", line: 3 }]) });
    expect(JSON.stringify(flagged!.payload)).not.toContain(TOKEN);
  });

  it("restores an old version as a new one, through the write path", async () => {
    const s = await seedDocPage();
    await write(s, V1, { baseVersion: null });
    await write(s, doc("# Apex proposal", "Price: 12."), { baseVersion: 1 });
    const actor = { id: s.userId, kind: "person" as const };
    expect(await restoreVersion({ actor, organisationId: s.organisationId, pageId: s.pageId, version: 1, baseVersion: 1, idempotencyKey: randomId() })).toMatchObject({
      ok: false,
      reason: "stale-base",
    });
    expect(await restoreVersion({ actor, organisationId: s.organisationId, pageId: s.pageId, version: 1, baseVersion: 2, idempotencyKey: randomId() })).toMatchObject({ ok: true, version: 3 });
    expect((await versionRows(s.pageId))[2]).toMatchObject({ markdown: V1, channel: "restore", note: "Restored version 1" });
    // Restoring into a live session merges like any outside write.
    await hooks.open(s.pageId);
    expect(await liveText(s.pageId)).toBe(normalise(V1));
  });

  it("names a version, and only an editor may", async () => {
    const s = await seedDocPage();
    await write(s, V1, { baseVersion: null });
    const reader = await addUser(s.organisationId);
    const name = (actorId: string, version: number, value: string | null) =>
      nameVersion({ actor: { id: actorId, kind: "person" }, organisationId: s.organisationId, pageId: s.pageId, version, name: value });
    expect(await name(s.userId, 1, "  Sent to Apex, v2 ")).toEqual({ ok: true });
    expect((await versionRows(s.pageId))[0]!.name).toBe("Sent to Apex, v2");
    expect(await name(reader, 1, "Mine")).toEqual({ ok: false, reason: "forbidden" });
    expect(await name(s.userId, 9, "Nope")).toEqual({ ok: false, reason: "not-found" });
    expect(await name(s.userId, 1, null)).toEqual({ ok: true });
    expect((await versionRows(s.pageId))[0]!.name).toBeNull();
  });
});
