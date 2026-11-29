/**
 * §18's "a proposal is accepted change by change" (design §6.7; docs/proposals.md): the version an
 * acceptance makes is exactly the base with the accepted changes, its authors are the reviewer and the
 * proposer on channel `proposal`, and nothing is applied that the reviewer did not see, or by someone who
 * may no longer edit, or twice.
 */
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { getDb } from "@/lib/db/client";
import { docState, proposals, spaceMembers } from "@/lib/db/schema";
import { latest, liveText, says, type, versionRows } from "@/lib/write/test-fixtures";
import { createSessionHooks } from "@/lib/write/session";
import { decideChanges } from "./accept";
import { BASE, changeRows, decide, doc, noticeJobs, propose, proposalRow, setting, suggest, clearNotices } from "./test-fixtures";
import { saveDraft } from "./write";

const THREE = doc("# Q4 pricing plan", "Price: 12 per seat.", "Scope: two sites.", "Support: email and phone.", "Onboarding: one call.", "Terms: net 45.");

afterAll(clearNotices);

describe("accepting a proposal change by change", () => {
  it("makes one version: exactly the base with the first and third changes, by the reviewer and the proposer, on channel proposal", async () => {
    const s = await setting();
    const p = await propose(s, s.agent, THREE);
    if (!p.ok) throw new Error(p.message);
    expect(p.changes).toHaveLength(3);
    const r = await decide(s, s.cal, p.proposalId, [
      [1, "accept"],
      [2, "reject"],
      [3, "accept"],
    ]);
    expect(r).toMatchObject({ ok: true, status: "partly-accepted", version: 2, replayed: false });
    const [, v2] = await versionRows(s.pageId);
    expect(says(v2!.markdown!)).toEqual(["Q4 pricing plan", "Price: 12 per seat.", "Scope: two sites.", "Support: email only.", "Onboarding: one call.", "Terms: net 45."]);
    expect(v2!.channel).toBe("proposal");
    expect(v2!.authorIds).toEqual([s.cal.id, s.agent.id]);
    // The session stays on the proposal: an accepted AI suggestion is a person's act.
    expect(v2!.mcpSessionId).toBeNull();
    expect(await proposalRow(p.proposalId)).toMatchObject({ status: "partly-accepted", decidedBy: s.cal.id, decidedVersion: 2, mcpSessionId: "mcs_test" });
    expect((await changeRows(p.proposalId)).map((c) => [c.decision, c.appliedVersion])).toEqual([
      ["accepted", 2],
      ["rejected", null],
      ["accepted", 2],
    ]);
  });

  it("decides one change at a time, each accepted one its own version, and closes when the last is decided", async () => {
    const s = await setting();
    const p = await suggest(s, s.bea, THREE);
    if (!p.ok || !p.proposalId) throw new Error("no draft");
    expect(await decide(s, s.eve, p.proposalId, [[1, "accept"]])).toMatchObject({ ok: true, status: "open", version: 2 });
    expect(await decide(s, s.eve, p.proposalId, [[2, "reject"]])).toMatchObject({ ok: true, status: "open", version: 2 });
    expect(await decide(s, s.eve, p.proposalId, [[3, "accept"]])).toMatchObject({ ok: true, status: "partly-accepted", version: 3 });
    expect(says((await versionRows(s.pageId))[2]!.markdown!)).toEqual(["Q4 pricing plan", "Price: 12 per seat.", "Scope: two sites.", "Support: email only.", "Onboarding: one call.", "Terms: net 45."]);
    // Bea is told once, when it closes.
    expect((await noticeJobs(p.proposalId)).map((j) => (j.payload as { event: string }).event)).toEqual(["opened", "decided"]);
  });

  it("accepts all in one version, and rejects the whole with no version", async () => {
    const s = await setting();
    const all = await propose(s, s.agent, THREE);
    if (!all.ok) throw new Error(all.message);
    expect(await decide(s, s.cal, all.proposalId, [[1, "accept"], [2, "accept"], [3, "accept"]])).toMatchObject({ ok: true, status: "accepted", version: 2 });
    expect(says((await versionRows(s.pageId))[1]!.markdown!)).toEqual(says(THREE));
    const none = await propose(s, s.agent, doc("# Q4 pricing plan", "Price: 99."));
    if (!none.ok) throw new Error(none.message);
    expect(await decideChanges({ actor: s.cal, organisationId: s.org.id, proposalId: none.proposalId, all: "reject" })).toMatchObject({ ok: true, status: "rejected", version: null });
    expect(await latest(s.pageId)).toBe(2);
  });

  it("refuses a change revised after the reviewer looked: this change was revised, look again", async () => {
    const s = await setting();
    const p = await suggest(s, s.bea, THREE);
    if (!p.ok || !p.proposalId) throw new Error("no draft");
    const seen = await changeRows(p.proposalId);
    // Bea types on: her first change is now another.
    const draft = await proposalRow(p.proposalId);
    expect(await saveDraft({ actor: s.bea, organisationId: s.org.id, pageId: s.pageId, proposalId: p.proposalId, baseVersion: draft.baseVersion, markdown: THREE.replace("12 per seat", "11 per seat") })).toMatchObject({ ok: true });
    const r = await decideChanges({ actor: s.cal, organisationId: s.org.id, proposalId: p.proposalId, decisions: [{ number: seen[0]!.number, hash: seen[0]!.hash, decision: "accept" }] });
    expect(r).toMatchObject({ ok: false, reason: "revised", message: expect.stringMatching(/revised.*look at it again/i) });
    expect(await latest(s.pageId)).toBe(1);
    // The others kept their hashes, so they still decide as seen.
    expect(await decideChanges({ actor: s.cal, organisationId: s.org.id, proposalId: p.proposalId, decisions: [{ number: seen[2]!.number, hash: seen[2]!.hash, decision: "accept" }] })).toMatchObject({ ok: true, version: 2 });
  });

  it("refuses a reviewer whose edit right went between looking and accepting, under the lock", async () => {
    const s = await setting();
    const p = await propose(s, s.agent, THREE);
    if (!p.ok) throw new Error(p.message);
    const seen = await changeRows(p.proposalId);
    await getDb().update(spaceMembers).set({ spaceRight: "read" }).where(eq(spaceMembers.userId, s.eve.id));
    const r = await decideChanges({ actor: s.eve, organisationId: s.org.id, proposalId: p.proposalId, decisions: [{ number: seen[0]!.number, hash: seen[0]!.hash, decision: "accept" }] });
    expect(r).toMatchObject({ ok: false, reason: "forbidden" });
    // A reader never reviews, and neither does an AI.
    expect(await decide(s, s.bea, p.proposalId, [[1, "accept"]])).toMatchObject({ ok: false, reason: "forbidden" });
    expect(await decide(s, s.agent, p.proposalId, [[1, "accept"]])).toMatchObject({ ok: false, reason: "forbidden" });
    expect(await latest(s.pageId)).toBe(1);
  });

  it("merges an acceptance into a live session, and refuses it as retryable while the page is in clash", async () => {
    const s = await setting();
    const p = await propose(s, s.agent, THREE);
    if (!p.ok) throw new Error(p.message);
    // Eve has the page open and has typed below the passage the suggestion changes.
    await createSessionHooks().open(s.pageId);
    await type({ organisationId: s.org.id, pageId: s.pageId }, `${BASE}\nNotes from the call.\n`, s.eve.id);
    expect(await decide(s, s.cal, p.proposalId, [[1, "accept"]])).toMatchObject({ ok: true, version: 2 });
    expect(says(await liveText(s.pageId))).toEqual(["Q4 pricing plan", "Price: 12 per seat.", "Scope: two sites.", "Support: email only.", "Onboarding: one call.", "Terms: net 30.", "Notes from the call."]);

    await getDb().update(docState).set({ state: "clash" }).where(eq(docState.pageId, s.pageId));
    expect(await decide(s, s.cal, p.proposalId, [[2, "accept"]])).toMatchObject({ ok: false, reason: "clash", retryable: true });
    expect((await changeRows(p.proposalId))[1]!.decision).toBeNull();
  });

  it("applies a repeated acceptance once, and answers it as it was", async () => {
    const s = await setting();
    const p = await propose(s, s.agent, THREE);
    if (!p.ok) throw new Error(p.message);
    const picks: Array<[number, "accept" | "reject"]> = [[1, "accept"], [2, "accept"]];
    const first = await decide(s, s.cal, p.proposalId, picks);
    const again = await decide(s, s.cal, p.proposalId, picks);
    expect(first).toMatchObject({ ok: true, version: 2, replayed: false });
    expect(again).toMatchObject({ ok: true, version: 2, replayed: true });
    expect(await latest(s.pageId)).toBe(2);
    // Deciding the same change the other way is refused.
    expect(await decide(s, s.cal, p.proposalId, [[1, "reject"]])).toMatchObject({ ok: false, reason: "closed" });
  });

  it("answers a proposal on another organisation's page, or one that does not exist, as missing", async () => {
    const s = await setting();
    const other = await setting();
    const p = await propose(s, s.agent, THREE);
    if (!p.ok) throw new Error(p.message);
    const seen = await changeRows(p.proposalId);
    expect(await decideChanges({ actor: other.cal, organisationId: other.org.id, proposalId: p.proposalId, decisions: [{ number: 1, hash: seen[0]!.hash, decision: "accept" }] })).toMatchObject({ ok: false, reason: "not-found" });
    expect(await decideChanges({ actor: s.cal, organisationId: s.org.id, proposalId: "prp_nothing", all: "reject" })).toMatchObject({ ok: false, reason: "not-found" });
    expect((await getDb().select().from(proposals).where(eq(proposals.id, p.proposalId)))[0]!.status).toBe("open");
  });
});
