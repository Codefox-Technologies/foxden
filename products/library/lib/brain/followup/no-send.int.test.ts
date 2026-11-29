import { and, eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/lib/db/client";
import { brainFollowups, jobOutbox, roomPublications, roomQuestions, roomReplies, spaceMembers } from "@/lib/db/schema";
import { handleMcpMessage } from "@/lib/mcp/server";
import { libraryToolset } from "@/lib/mcp/tools";
import { myQuestions } from "@/lib/rooms/visits/questions";
import { askOn, model, readItem, seedFollowupWorld, type FollowupWorld } from "@/lib/test/followups";
import type { Clock } from "@/lib/test/visits";
import { draftFollowup } from "./draft";
import { discardFollowup, FollowupRefused, markFollowupSent, sendFollowupAnswer } from "./outcome";

// Mail set up, so anything Library sent an outsider would be on the queue; AI on through Foxden Admin, so the
// triggers queue drafts.
const KEYS = vi.hoisted(() => {
  process.env.RESEND_API_KEY = "re_test_not_a_key";
  process.env.LIBRARY_EMAIL_FROM = "Library <library@example.test>";
  process.env.CODEFOX_AUTH_ORIGIN = "http://admin.followup.test";
  process.env.CODEFOX_AUTH_FEED_SECRET = "library-followup-feed-secret-0123456789";
  return ["RESEND_API_KEY", "LIBRARY_EMAIL_FROM", "CODEFOX_AUTH_ORIGIN", "CODEFOX_AUTH_FEED_SECRET"];
});
afterAll(() => {
  for (const k of KEYS) delete process.env[k];
});

/**
 * Library never sends a follow-up (B5; rule 1, one gate at the door out). Drafting, discarding and marking one sent put
 * nothing on the queue for anyone outside and change nothing an outsider can open; no MCP tool sends one; an agent
 * cannot send one; only a person's "send the answer" reaches the reader, through the room's own answer.
 */

const db = () => getDb();
let w: FollowupWorld;
let clock: Clock;
beforeEach(async () => {
  w = await seedFollowupWorld();
  clock = { t: Date.now() };
});

/** What the queue holds for this organisation that goes to someone outside it (the owner's own alerts do not). */
async function outward() {
  const rows = await db().select({ kind: jobOutbox.kind, payload: jobOutbox.payload }).from(jobOutbox);
  return rows.filter((r) => r.payload.organisationId === w.org.id && /room-answer|room-invite|room-code|gate-let-in|email\.share|deliver\.fennec\./.test(r.kind)).map((r) => r.kind);
}

const outsiderSees = async () => ({
  replies: (await myQuestions(db(), { id: w.roomId, organisationId: w.org.id }, w.readers.sam.id, w.items.security)).flatMap((q) => q.replies),
  publications: (await db().select().from(roomPublications).where(eq(roomPublications.roomId, w.roomId))).length,
});

describe("a draft never reaches the reader without a person", () => {
  it("drafting, discarding and marking sent send nothing, and change nothing the reader can open", async () => {
    await askOn(clock, w.readers.sam, w.items.security, "How long are backups kept?");
    const [q] = await db().select().from(roomQuestions).where(eq(roomQuestions.roomId, w.roomId));
    const before = await outsiderSees();
    expect(await outward()).toEqual([]);

    const { deps } = model();
    const answer = await draftFollowup(db(), { organisationId: w.org.id, roomId: w.roomId, inviteeId: w.readers.sam.id, trigger: "question", questionId: q!.id }, deps);
    await readItem(clock, w.readers.sam, w.items.pricing, 30);
    const note = await draftFollowup(db(), { organisationId: w.org.id, roomId: w.roomId, inviteeId: w.readers.sam.id, trigger: "asked", slot: "note-1" }, deps);
    expect([answer.status, note.status]).toEqual(["drafted", "drafted"]);
    expect(await outward()).toEqual([]);
    expect(await outsiderSees()).toEqual(before);

    await discardFollowup(db(), w.owner, (answer as { followupId: string }).followupId);
    await markFollowupSent(db(), w.owner, (note as { followupId: string }).followupId, "Thanks for reading, Sam.");
    expect(await outward()).toEqual([]);
    expect(await outsiderSees()).toEqual(before);
    expect((await db().select().from(roomReplies).where(eq(roomReplies.roomId, w.roomId)))).toEqual([]);
  });

  it("an agent may not send one, and no MCP tool does", async () => {
    await askOn(clock, w.readers.sam, w.items.security, "How long are backups kept?");
    const [q] = await db().select().from(roomQuestions).where(eq(roomQuestions.roomId, w.roomId));
    const drafted = await draftFollowup(db(), { organisationId: w.org.id, roomId: w.roomId, inviteeId: w.readers.sam.id, trigger: "question", questionId: q!.id }, model().deps);
    const id = (drafted as { followupId: string }).followupId;
    // Even managing the room's space.
    await db().update(spaceMembers).set({ spaceRight: "manage" }).where(and(eq(spaceMembers.spaceId, w.space.id), eq(spaceMembers.userId, w.identity.userId)));
    await expect(sendFollowupAnswer(db(), w.identity.viewer, id, "Kept for thirty days.")).rejects.toBeInstanceOf(FollowupRefused);
    await expect(markFollowupSent(db(), w.identity.viewer, id, "Kept for thirty days.")).rejects.toBeInstanceOf(FollowupRefused);
    expect(await outward()).toEqual([]);

    const res = await handleMcpMessage({ jsonrpc: "2.0", id: 1, method: "tools/list" }, { user: { id: w.identity.userId, organisationId: w.org.id, role: "member", kind: "agent", name: "Brain" }, keyRef: "key_x", sessionId: "key_x" }, libraryToolset);
    const tools = (res!.result as { tools: Array<{ name: string; annotations?: { readOnlyHint?: boolean } }> }).tools;
    const followups = tools.filter((t) => /followup/.test(t.name));
    expect(followups.map((t) => t.name).sort()).toEqual(["draft_followup", "list_followups"]);
    expect(tools.some((t) => /send|mark_sent/.test(t.name) && /followup/.test(t.name))).toBe(false);
  });

  it("a person sends the answer, as they changed it, through the room's own answer: once, to the reader alone", async () => {
    await askOn(clock, w.readers.sam, w.items.security, "How long are backups kept?");
    const [q] = await db().select().from(roomQuestions).where(eq(roomQuestions.roomId, w.roomId));
    const drafted = await draftFollowup(db(), { organisationId: w.org.id, roomId: w.roomId, inviteeId: w.readers.sam.id, trigger: "question", questionId: q!.id }, model().deps);
    const id = (drafted as { followupId: string }).followupId;
    const sent = await sendFollowupAnswer(db(), w.owner, id, "  Thirty days, Sam. Each backup runs at night.  ");
    expect(sent.mailed).toBe(true);
    await expect(sendFollowupAnswer(db(), w.owner, id, "Again.")).rejects.toThrow(/sent already/);
    expect(await outward()).toEqual(["library.deliver.email.room-answer"]);
    const [row] = await db().select().from(brainFollowups).where(eq(brainFollowups.id, id));
    expect(row).toMatchObject({ state: "sent", sentVia: "answer", body: "Thirty days, Sam. Each backup runs at night.", decidedBy: w.owner.id });
    expect(row!.draft).not.toBe(row!.body);
    const seen = await myQuestions(db(), { id: w.roomId, organisationId: w.org.id }, w.readers.sam.id, w.items.security);
    expect(seen[0]!.replies.map((r) => r.body)).toEqual(["Thirty days, Sam. Each backup runs at night."]);
    // Another reader sees nothing of it.
    expect(await myQuestions(db(), { id: w.roomId, organisationId: w.org.id }, w.readers.alex.id, w.items.security)).toEqual([]);
  });
});
