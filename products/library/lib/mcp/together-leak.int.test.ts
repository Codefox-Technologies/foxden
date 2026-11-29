import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { settleNotices } from "@/lib/comments/test-jobs";
import { BASE, clearNotices, doc, setting, type Setting } from "@/lib/proposals/test-fixtures";
import { seedOrg, seedPerson } from "@/lib/test/shell-factories";
import { write } from "@/lib/write/test-fixtures";
import { REFUSALS } from "./refusals";
import { call, ctxOf, key } from "./test-calls";

/**
 * The leak rule (§7.5, §16.4) for phase 3's reads and writes over MCP: `read_page`'s `include_comments` and
 * `include_proposals` give nothing of a page the caller cannot read, in their organisation or another, and an
 * agent identity never reads a credential-flagged comment, quote or proposal; `comment` reaches no thread or
 * suggestion through a page it is not on.
 */

const TOKEN = "ghp_Q7v2Kx9LmZ4pR8tY3wN6bJ1cH5dF0gSaEe2U"; // a GitHub token's shape, flagged by the shared scanner
const SECRET = "Acquisition of Apex Rigging";

let s: Setting;
let other: Setting;
let outsider: Awaited<ReturnType<typeof seedPerson>>;
let foreign: Awaited<ReturnType<typeof seedPerson>>;
let quoted: { thread_id: string };
let flagged: { thread_id: string; comment_id: string };
let proposal: { proposal_id: string };
let otherThread: { thread_id: string };

beforeAll(async () => {
  s = await setting({ markdown: doc(BASE, SECRET, `Deploy key: ${TOKEN}`) });
  other = await setting();
  outsider = await seedPerson(s.org, { role: "admin", name: "Otto Outsider" });
  foreign = await seedPerson(await seedOrg(), { role: "admin" });
  quoted = (await call(ctxOf(s.eve), "comment", { page_id: s.pageId, body: `About the ${SECRET}.`, quote: SECRET, idempotency_key: key() })).data as typeof quoted;
  flagged = (await call(ctxOf(s.eve), "comment", { page_id: s.pageId, body: `Rotate ${TOKEN} today.`, quote: `Deploy key: ${TOKEN}`, idempotency_key: key() })).data as typeof flagged;
  // The key is taken out of the page, so its latest version is one an agent reads; the thread still quotes version 1.
  await write({ organisationId: s.org.id, pageId: s.pageId, userId: s.cal.id }, doc(BASE, SECRET), { baseVersion: 1 });
  proposal = (await call(ctxOf(s.eve), "propose_edit", { page_id: s.pageId, base_version: 2, markdown: doc(BASE, `${SECRET}, signed.`, `Deploy key: ${TOKEN}`), idempotency_key: key() })).data as typeof proposal;
  otherThread = (await call(ctxOf(other.eve), "comment", { page_id: other.pageId, body: "Elsewhere.", idempotency_key: key() })).data as typeof otherThread;
});

afterAll(async () => {
  await clearNotices();
  await settleNotices([s.org.id, other.org.id]);
});

describe("read_page's include_comments and include_proposals", () => {
  it("give nothing of a page the caller cannot read, a manager of its organisation or of another included", async () => {
    for (const who of [outsider, foreign]) {
      const r = await call(ctxOf(who), "read_page", { page_id: s.pageId, include_comments: "all", include_proposals: "all" });
      expect(r).toMatchObject({ isError: true, data: { error: "not-found" } });
      const said = JSON.stringify(r);
      for (const leak of [SECRET, quoted.thread_id, proposal.proposal_id, "Rotate"]) expect(said).not.toContain(leak);
    }
  });

  it("never give an agent a flagged comment, quote or proposal, and give a person all three", async () => {
    const asAgent = await call(ctxOf(s.agent), "read_page", { page_id: s.pageId, include_comments: "all", include_proposals: "all" });
    expect(asAgent.isError).toBeFalsy();
    const threads = new Map(asAgent.data.comments.map((t: { id: string }) => [t.id, t]));
    expect(threads.get(flagged.thread_id)).toMatchObject({ quote: null, withheld: "credential-flagged", comments: [{ body: null, withheld: "credential-flagged" }] });
    expect(threads.get(quoted.thread_id)).toMatchObject({ quote: SECRET, comments: [{ body: `About the ${SECRET}.` }] });
    expect(asAgent.data.proposals[0]).toMatchObject({ id: proposal.proposal_id, withheld: "credential-flagged" });
    expect(JSON.stringify(asAgent.data)).not.toContain(TOKEN);

    const asEve = await call(ctxOf(s.eve), "read_page", { page_id: s.pageId, include_comments: "all", include_proposals: "all" });
    const said = JSON.stringify(asEve.data);
    expect(said).toContain(`Rotate ${TOKEN} today.`);
    expect(asEve.data.proposals[0]).not.toHaveProperty("withheld");
  });
});

describe("comment", () => {
  it("reaches no thread and no suggestion through a page it is not on, and nothing on a page the caller cannot read", async () => {
    const ctx = ctxOf(other.eve);
    expect((await call(ctx, "comment", { page_id: other.pageId, reply_to: quoted.thread_id, body: "x", idempotency_key: key() })).data.error).toBe("not-found");
    expect((await call(ctx, "comment", { page_id: other.pageId, proposal_id: proposal.proposal_id, body: "x", idempotency_key: key() })).data.error).toBe("not-found");
    // Its own thread, on its own page: fine.
    expect((await call(ctx, "comment", { page_id: other.pageId, reply_to: otherThread.thread_id, body: "Here.", idempotency_key: key() })).isError).toBeFalsy();
    for (const who of [outsider, foreign]) {
      const r = await call(ctxOf(who), "comment", { page_id: s.pageId, reply_to: quoted.thread_id, body: "x", idempotency_key: key() });
      // The not-found every unreadable page gets, its fix and who included (release 2): nothing about this one.
      expect(r.data).toEqual({ error: "not-found", message: `There is no page with that id that you can open. ${REFUSALS["not-found"].fix}`, fix: REFUSALS["not-found"].fix, who: { role: "you" } });
    }
  });
});
