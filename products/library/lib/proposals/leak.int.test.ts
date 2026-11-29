/**
 * §7.5 and §8.4 for proposals (design §6.7; docs/proposals.md): no proposal, change or count reaches anyone
 * through a share, a room's delivery, search or the graph, or crosses an organisation; someone who lost the
 * page, or reads it only through a share, sees none; a page in the trash shows none; and a flagged proposal
 * is withheld from an agent identity.
 */
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { getDb } from "@/lib/db/client";
import { pages, spaceMembers } from "@/lib/db/schema";
import { wholeGraph } from "@/lib/graph/query";
import { deliverable } from "@/lib/outsiders/deliver";
import { search } from "@/lib/search/query";
import { createShare } from "@/lib/shares/write";
import { seedPerson } from "@/lib/test/shell-factories";
import type { Viewer } from "@/lib/spaces/access";
import { liveProposals } from "./live";
import { proposalReview, proposalsOf } from "./read";
import { doc, propose, setting, clearNotices } from "./test-fixtures";

const SECRET_WORD = "zebracornish";
const TOKEN = "ghp_Q7v2Kx9LmZ4pR8tY3wN6bJ1cH5dF0gSaEe2U"; // a GitHub token's shape, flagged by the shared scanner
const viewerOf = (p: { id: string; organisationId: string }, role: "admin" | "member" = "member"): Viewer => ({ id: p.id, organisationId: p.organisationId, role });

async function proposed(markdown = doc("# Q4 pricing plan", `Price: ${SECRET_WORD} per seat.`, "Scope: two sites.", "Support: email only.", "Onboarding: one call.", "Terms: net 30.")) {
  const s = await setting({ visibility: "private" });
  const p = await propose(s, s.agent, markdown);
  if (!p.ok) throw new Error(p.message);
  return { s, proposalId: p.proposalId };
}

afterAll(clearNotices);

describe("proposals never leak", () => {
  it("reach no search, graph or delivery of the page", async () => {
    const { s, proposalId } = await proposed();
    const cal = viewerOf(s.cal);
    expect((await search(getDb(), cal, SECRET_WORD)).total).toBe(0);
    const graph = JSON.stringify(await wholeGraph(getDb(), cal));
    expect(graph).not.toContain(SECRET_WORD);
    expect(graph).not.toContain(proposalId);
    // What a share or a room serves is a pinned version, through the delivery boundary.
    const served = JSON.stringify(await deliverable(getDb(), { organisationId: s.org.id, pageId: s.pageId }, "latest"));
    expect(served).not.toContain(SECRET_WORD);
  });

  it("are not shown to a colleague who reads the page through a share", async () => {
    const { s, proposalId } = await proposed();
    const dan = await seedPerson(s.org, { name: "Dan Colleague" });
    expect(await createShare(getDb(), viewerOf(s.cal), s.pageId, { kind: "member", email: dan.email, version: 1 })).toMatchObject({ ok: true });
    expect(await proposalsOf(getDb(), viewerOf(dan), s.pageId)).toBeNull();
    expect(await proposalReview(getDb(), viewerOf(dan), s.pageId, proposalId)).toBeNull();
  });

  it("are nobody's in another organisation, and gone for someone who lost the page or once it is in the trash", async () => {
    const { s, proposalId } = await proposed();
    const other = await setting();
    const outsider = viewerOf(other.cal, "admin");
    expect(await proposalsOf(getDb(), outsider, s.pageId)).toBeNull();
    expect(await proposalReview(getDb(), { ...outsider, organisationId: s.org.id }, s.pageId, proposalId)).toBeNull();
    // A proposal is found only on its own page.
    expect(await proposalReview(getDb(), viewerOf(other.cal), other.pageId, proposalId)).toBeNull();

    expect(await proposalsOf(getDb(), viewerOf(s.bea), s.pageId)).toHaveLength(1);
    await getDb().delete(spaceMembers).where(eq(spaceMembers.userId, s.bea.id));
    expect(await proposalsOf(getDb(), viewerOf(s.bea), s.pageId)).toBeNull();
    expect(await proposalReview(getDb(), viewerOf(s.bea), s.pageId, proposalId)).toBeNull();

    await getDb().update(pages).set({ trashedAt: new Date() }).where(eq(pages.id, s.pageId));
    expect(await proposalsOf(getDb(), viewerOf(s.cal), s.pageId)).toBeNull();
  });

  it("carry only fingerprints and a short preview to live clients, never the proposal's text", async () => {
    const long = `${"A long paragraph of context. ".repeat(60)}${SECRET_WORD}`;
    const { s } = await proposed(doc("# Q4 pricing plan", "Price: 10 per seat.", "Scope: two sites.", "Support: email only.", "Onboarding: one call.", "Terms: net 30.", long));
    const live = await liveProposals(getDb(), s.pageId);
    expect(live).toHaveLength(1);
    expect(JSON.stringify(live).length).toBeLessThan(1500);
    expect(Object.keys(live[0]!.changes[0]!).sort()).toEqual(["after", "before", "number", "preview", "prints"]);
  });

  it("withhold a flagged proposal's text from an agent identity, and show it to people", async () => {
    const { s, proposalId } = await proposed(doc("# Q4 pricing plan", `Price: 10 per seat. Token ${TOKEN}`, "Scope: two sites.", "Support: email only.", "Onboarding: one call.", "Terms: net 30."));
    const asAgent = { ...viewerOf(s.agent), kind: "agent" as const };
    const [seen] = (await proposalsOf(getDb(), asAgent, s.pageId, { text: true }))!;
    expect(seen).toMatchObject({ credentialFlagged: true, withheld: true, markdown: null });
    expect(seen!.changes.every((c) => c.baseMarkdown === null && c.proposedMarkdown === null)).toBe(true);
    expect(JSON.stringify(await proposalReview(getDb(), asAgent, s.pageId, proposalId))).not.toContain(TOKEN);
    const [shown] = (await proposalsOf(getDb(), viewerOf(s.cal), s.pageId, { text: true }))!;
    expect(shown).toMatchObject({ credentialFlagged: true, withheld: false });
    expect(shown!.markdown).toContain(TOKEN);
  });
});
