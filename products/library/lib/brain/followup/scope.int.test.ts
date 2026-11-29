import { and, desc, eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { getDb } from "@/lib/db/client";
import { brainFollowups, brainRuns, pages, roomItems, roomQuestions, spaceMembers, versions } from "@/lib/db/schema";
import { addItem } from "@/lib/rooms/items";
import { publishVersion } from "@/lib/rooms/publish";
import { createRoom } from "@/lib/rooms/rooms";
import { writePage } from "@/lib/write/write";
import { askOn, lineOf, model, pagesIn, PRICING, readItem, seedFollowupWorld, STANDALONE, type FollowupWorld } from "@/lib/test/followups";
import type { Clock } from "@/lib/test/visits";
import { newId } from "@/lib/ids";
import { ROOM_DATA_RULE } from "../context";
import { draftFollowup } from "./draft";

/**
 * What a follow-up may read (B5, the default scope of open question 7): the room's own items, as the room showed them
 * to this reader. Only the published version, never a newer one; never a page the room does not show, one marked
 * internal, or a flagged version; never another reader's name, address or question, or another room. Each citation
 * resolves to the version the room showed. Against a stand-in model that records each payload as sent.
 */

const db = () => getDb();
let w: FollowupWorld;
let clock: Clock;
beforeEach(async () => {
  w = await seedFollowupWorld();
  clock = { t: Date.now() };
});

const latest = async (pageId: string) => (await db().select().from(versions).where(eq(versions.pageId, pageId)).orderBy(desc(versions.number)).limit(1))[0]!;
const edit = async (pageId: string, markdown: string) => {
  const v = await latest(pageId);
  const r = await writePage({ actor: { id: w.owner.id, kind: "person" }, organisationId: w.org.id, pageId, baseVersion: v.number, markdown, channel: "import", idempotencyKey: newId("job") });
  if (!r.ok) throw new Error(r.message);
};

async function ask(body: string, reader = w.readers.sam, item = w.items.security) {
  await askOn(clock, reader, item, body);
  const [q] = await db().select().from(roomQuestions).where(and(eq(roomQuestions.roomId, w.roomId), eq(roomQuestions.body, body)));
  return q!;
}

const draftFor = (questionId: string, deps = model().deps) => draftFollowup(db(), { organisationId: w.org.id, roomId: w.roomId, inviteeId: w.readers.sam.id, trigger: "question", questionId }, deps);

describe("the default scope: the room's own items, as this reader was shown them", () => {
  it("sends only the published versions, and each citation is the version the room showed", async () => {
    const shown = await latest(w.pages.security);
    // Changed since it was published: the room still shows the version it was given.
    await edit(w.pages.security, "# Security\n\nNothing is encrypted any more, and nobody keeps backups.\n");
    const q = await ask("How long are backups kept?");
    const { gateway, deps } = model();
    expect((await draftFor(q.id, deps)).status).toBe("drafted");
    const sent = gateway.calls[0]!;
    expect(sent.system).toContain(ROOM_DATA_RULE);
    expect(sent.user).toContain("Backups run every night and are kept for thirty days.");
    expect(sent.user).not.toContain("Nothing is encrypted any more");
    expect(sent.user).not.toContain("The margin on the plan is high");
    expect(pagesIn(sent.user)).toHaveLength(2);

    const [draft] = await db().select().from(brainFollowups).where(eq(brainFollowups.questionId, q.id));
    const cited = draft!.points.flatMap((p) => p.citations);
    expect(cited.length).toBeGreaterThan(0);
    for (const c of cited) {
      expect(c).toMatchObject({ pageId: w.pages.security, versionId: shown.id, version: shown.number, itemId: w.items.security });
      // Word for word in the version it names.
      const [v] = await db().select({ markdown: versions.markdown }).from(versions).where(eq(versions.id, c.versionId));
      expect(v!.markdown!.replace(/\s+/g, " ")).toContain(c.quote.replace(/\s+/g, " "));
    }
    // The run log holds the ids it read, never the text.
    const [run] = await db().select().from(brainRuns).where(eq(brainRuns.id, draft!.runId));
    expect(run!.readVersionIds.sort()).toEqual([shown.id, (await latest(w.pages.pricing)).id].sort());

    // Published again: the next draft reads the new version.
    await publishVersion(db(), w.owner, w.items.security, { version: "latest" });
    const q2 = await ask("Is anything encrypted?");
    const next = model();
    // A person asks (the quiet period holds the reader's automatic drafts for a day).
    await draftFollowup(db(), { organisationId: w.org.id, roomId: w.roomId, inviteeId: w.readers.sam.id, trigger: "asked", questionId: q2.id, slot: "again" }, next.deps);
    expect(next.gateway.calls[0]!.user).toContain("Nothing is encrypted any more");
  });

  it("never sends a page marked internal, a flagged version, or a page the room does not show", async () => {
    // Added to the room, then marked internal: the room withdraws it.
    await addItem(db(), w.owner, w.roomId, { pageId: w.pages.internal, version: "latest" });
    await db().update(pages).set({ audience: "internal" }).where(eq(pages.id, w.pages.internal));
    await db().transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL library.purge = 'on'`);
      await tx.update(versions).set({ credentialFlagged: true }).where(eq(versions.pageId, w.pages.pricing));
    });
    const q = await ask("What does it cost?");
    const { gateway, deps } = model();
    await draftFor(q.id, deps);
    const user = gateway.calls[0]!.user;
    expect(user).not.toContain("The margin on the plan is high");
    expect(user).not.toContain(lineOf(PRICING));
    expect(pagesIn(user)).toHaveLength(1);
  });

  it("names no other reader, their question or another room, in the payload or the draft", async () => {
    await createRoom(db(), w.owner, { spaceId: w.space.id, preset: "deal", name: "Acme: the renewal", preparedFor: "Acme" });
    await ask("Does Acme get the same terms as us?", w.readers.alex, w.items.pricing);
    const q = await ask("How long are backups kept?");
    const { gateway, deps } = model();
    await draftFor(q.id, deps);
    const user = gateway.calls[0]!.user;
    for (const leak of ["Alex", "alex@northwind.test", "Acme", "Does Acme get", "Robin", "renewal"]) expect(user).not.toContain(leak);
    expect(user).toContain("Reader's first name: Sam");
    const [draft] = await db().select().from(brainFollowups).where(eq(brainFollowups.questionId, q.id));
    expect(draft!.draft).not.toMatch(/Alex|Acme/);
  });

  it("drops a point whose quote is not in the page it names, and keeps the rest", async () => {
    const q = await ask("Is data encrypted?");
    const { deps } = model((call) => {
      const [first] = pagesIn(call.user);
      return {
        reply: {
          opening: "Hello Sam.",
          points: [
            { text: "Data is encrypted at rest.", question: 1, citations: [{ page: first!.n, quote: "All customer data is encrypted at rest." }] },
            { text: "We are certified twice over.", question: 1, citations: [{ page: first!.n, quote: "certified by two auditors" }] },
            { text: "It names a page never sent.", question: 1, citations: [{ page: 9, quote: "All customer data is encrypted at rest." }] },
          ],
          closing: "More soon.",
        },
      };
    });
    await draftFor(q.id, deps);
    const [draft] = await db().select().from(brainFollowups).where(eq(brainFollowups.questionId, q.id));
    expect(draft!.points.map((p) => p.text)).toEqual(["Data is encrypted at rest."]);
    expect(draft!.draft).toBe("Hello Sam.\n\nData is encrypted at rest.\n\nMore soon.");
  });
});

describe("where the brain may not read", () => {
  it("drafts nothing in a room whose space the brain is not a member of, and calls no model", async () => {
    await db().delete(spaceMembers).where(and(eq(spaceMembers.spaceId, w.space.id), eq(spaceMembers.userId, w.identity.userId)));
    const q = await ask("How long are backups kept?");
    const { gateway, deps } = model();
    expect(await draftFor(q.id, deps)).toEqual({ status: "skipped", why: "narrowed" });
    expect(gateway.calls).toHaveLength(0);
  });

  it("with no AI it says so, and calls nothing", async () => {
    const q = await ask("How long are backups kept?");
    const { gateway, deps } = model();
    expect(await draftFor(q.id, { ...deps, env: STANDALONE })).toEqual({ status: "skipped", why: "ai-off" });
    expect(gateway.calls).toHaveLength(0);
  });

  it("a removed item is not read", async () => {
    await db().update(roomItems).set({ removedAt: new Date(), removedBy: w.owner.id }).where(eq(roomItems.id, w.items.pricing));
    const q = await ask("What does it cost?");
    const { gateway, deps } = model();
    await draftFor(q.id, deps);
    expect(gateway.calls[0]!.user).not.toContain(lineOf(PRICING));
  });
});

// A reading-only follow-up says what was read most and what was not opened, in Library's own words.
describe("what the reader read", () => {
  it("tells the model what they read most and what they have not opened", async () => {
    await readItem(clock, w.readers.sam, w.items.security, 45);
    const { gateway, deps } = model();
    const out = await draftFollowup(db(), { organisationId: w.org.id, roomId: w.roomId, inviteeId: w.readers.sam.id, trigger: "asked", slot: "reading-1" }, deps);
    expect(out.status).toBe("drafted");
    const user = gateway.calls[0]!.user;
    expect(user).toMatch(/<reading>[\s\S]*Read Security for [\s\S]*Not opened yet: Pricing[\s\S]*<\/reading>/);
  });
});
