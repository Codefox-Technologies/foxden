/**
 * §6.6's "Outside write" row, for an accepted proposal (design §6.7: acceptance goes through the write path as
 * one version). One test per cell: idle, live with a clean merge, live with a clash, and clash.
 */
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { getDb } from "@/lib/db/client";
import { docState } from "@/lib/db/schema";
import { createSessionHooks } from "@/lib/write/session";
import { clashRows, latest, liveText, says, stateOf, type } from "@/lib/write/test-fixtures";
import { BASE, decide, doc, propose, setting, clearNotices } from "./test-fixtures";

const hooks = createSessionHooks();
const SUGGESTED = doc("# Q4 pricing plan", "Price: 12 per seat.", "Scope: two sites.", "Support: email only.", "Onboarding: one call.", "Terms: net 30.");

async function proposed() {
  const s = await setting();
  const p = await propose(s, s.agent, SUGGESTED);
  if (!p.ok) throw new Error(p.message);
  return { s, proposalId: p.proposalId, at: { organisationId: s.org.id, pageId: s.pageId } };
}

afterAll(clearNotices);

describe("§6.6, an accepted proposal as the outside write", () => {
  it("Idle: a new version, and the page stays idle", async () => {
    const { s, proposalId } = await proposed();
    expect(await decide(s, s.cal, proposalId, [[1, "accept"]])).toMatchObject({ ok: true, version: 2 });
    expect(await stateOf(s.pageId)).toMatchObject({ state: "idle" });
  });

  it("Live, clean merge: a new version, the live doc updated, the base moves", async () => {
    const { s, proposalId, at } = await proposed();
    await hooks.open(s.pageId);
    await type(at, `${BASE}\nTyped live.\n`, s.eve.id);
    expect(await decide(s, s.cal, proposalId, [[1, "accept"]])).toMatchObject({ ok: true, version: 2 });
    expect(await stateOf(s.pageId)).toMatchObject({ state: "live", baseVersion: 2 });
    expect(says(await liveText(s.pageId))).toEqual(["Q4 pricing plan", "Price: 12 per seat.", "Scope: two sites.", "Support: email only.", "Onboarding: one call.", "Terms: net 30.", "Typed live."]);
  });

  it("Live, clashing: the version is made, the clashing passage held both ways: Clash", async () => {
    const { s, proposalId, at } = await proposed();
    await hooks.open(s.pageId);
    // Eve changes the same price live, unsaved.
    await type(at, BASE.replace("Price: 10 per seat.", "Price: 9 per seat."), s.eve.id);
    expect(await decide(s, s.cal, proposalId, [[1, "accept"]])).toMatchObject({ ok: true, version: 2 });
    expect(await stateOf(s.pageId)).toMatchObject({ state: "clash", baseVersion: 2 });
    expect(await clashRows(s.pageId)).toHaveLength(1);
    expect(says(await liveText(s.pageId))[1]).toBe("Price: 9 per seat.");
  });

  it("Clash: refused with a retryable answer, and nothing decided", async () => {
    const { s, proposalId } = await proposed();
    await hooks.open(s.pageId);
    await getDb().update(docState).set({ state: "clash" }).where(eq(docState.pageId, s.pageId));
    expect(await decide(s, s.cal, proposalId, [[1, "accept"]])).toMatchObject({ ok: false, reason: "clash", retryable: true, currentVersion: 1 });
    expect(await latest(s.pageId)).toBe(1);
  });
});
