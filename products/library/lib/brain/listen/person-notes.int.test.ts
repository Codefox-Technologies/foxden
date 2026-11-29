import { buildMeetingDeleted, buildMeetingEnhanced, type MeetingEnhancedInput } from "@codefox/shared/contracts/events.ts";
import type { FennecPlacementAnswer } from "@codefox/shared/contracts/library-fennec.ts";
import { and, eq, isNull } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { parseEnv } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { revertSession } from "@/lib/ai-sessions/revert";
import { addComment } from "@/lib/comments/write";
import { audit, brainCallPages, pageChanges, pageProposals, pages, proposalChanges, proposals, spaceMembers, spaces, spaceTypes, untrustedSources, versions } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { createDocPage } from "@/lib/mcp/save";
import { restorePage } from "@/lib/pages/write";
import { decideChanges } from "@/lib/proposals/accept";
import { acceptPageProposal } from "@/lib/proposals/new-page";
import { createShare } from "@/lib/shares/write";
import { setAllowOutsideSharing } from "@/lib/spaces/write";
import { seedDocPage } from "@/lib/test/factories";
import { purgeDocText } from "@/lib/write/purge";
import { endSession, openSession } from "@/lib/write/session";
import { type } from "@/lib/write/test-fixtures";
import { writePage } from "@/lib/write/write";
import { brainIdentity } from "../identity";
import { setOrgBrain } from "../settings";
import { refile } from "../refile";
import { fileCall, type ListenDeps } from "./file";
import { forgetCall } from "./forget";
import { receiveArctic } from "./receive";
import { callKey } from "./render";

vi.hoisted(() => {
  process.env.LIBRARY_ARCTIC_SECRET = "arctic-library-test-secret-of-at-least-32-chars";
});

/**
 * A person's own words on a call's page (B2; docs/brain.md, "Call notes", point 5; 0100). Arctic sends a call again as
 * a matter of course (a corrected summary, a second pass over the recording), so the page is brought up to date many
 * times, and what a person wrote there has to be on it after every one: the difference between the brain's last text
 * and its new one goes onto the page as it stands. A page from before the brain's text was remembered is never
 * rewritten blind, forgetting and redaction take the brain's lines and leave a person's, and a page a person only
 * accepted from the brain's proposal is still the brain's own.
 */

const db = () => getDb();
const ID = "m_0a1b2c3d4e5f";
const STANDALONE = parseEnv({ DATABASE_URL: process.env.DATABASE_URL ?? "postgres://x/library_test", BASE_URL: "http://127.0.0.1:3480", APP_SECRET: "a-secret-of-at-least-thirty-two-characters" });
const allow = async () => ({ allow: true, wouldDeny: false, reason: null });
const NOTE = "Our own note: they liked the pilot.";
const SUMMARY = { tldr: "Northwind wants the renewal by December.", decisions: ["Move the start to January.", "Keep the current scope."], actionItems: [{ text: "Send the revised plan.", owner: "Sam" }], topics: ["Renewal timing"] };

async function world(opts: { reach?: "write" | "suggest" } = {}) {
  const s = await seedDocPage();
  const [type] = await db().select({ id: spaceTypes.id }).from(spaceTypes).where(and(eq(spaceTypes.organisationId, s.organisationId), eq(spaceTypes.key, "clients")));
  if (opts.reach) await db().update(spaceTypes).set({ agents: opts.reach }).where(eq(spaceTypes.id, type!.id));
  const client = newId("spc");
  await db().insert(spaces).values({ id: client, organisationId: s.organisationId, kind: "shared", typeId: type!.id, slug: `northwind-${client.slice(4).toLowerCase()}`, name: "Northwind", visibility: "org", createdBy: s.userId, createdChannel: "editor", linkedRecordId: "cmp_northwind" });
  await db().insert(spaceMembers).values({ organisationId: s.organisationId, spaceId: client, userId: s.userId, spaceRight: "manage" });
  const northwind: FennecPlacementAnswer = { companies: [{ id: "cmp_northwind", name: "Northwind", deal: { id: "dl_renewal", title: "Northwind renewal", stage: "Proposal" } }] };
  const deps = (answer: FennecPlacementAnswer = northwind): ListenDeps => ({ env: STANDALONE, decide: allow, place: async () => ({ ok: true, answer }) });
  const person = { id: s.userId, kind: "person" as const };
  const admin = { id: s.userId, organisationId: s.organisationId, role: "admin" as const };
  let hour = 11;
  /** Arctic sends the call (again): each push an hour after the last, filed at once. */
  const send = async (over: Partial<MeetingEnhancedInput> = {}, answer?: FennecPlacementAnswer) => {
    const event = buildMeetingEnhanced({
      orgId: s.organisationId,
      meetingId: ID,
      title: "Quarterly review",
      sourceUrl: `https://meet.example.test/?meeting=${ID}`,
      startedAt: "2026-11-04T10:00:00.000Z",
      durationSec: 1800,
      attendees: [
        { email: "ana@northwind.example", name: "Ana Lopez", external: true },
        { email: "admin@example.test", name: "Sam Seller", external: false },
      ],
      summary: SUMMARY,
      notes: "## Context\n\nThey are hiring a new lead.",
      visibility: "org",
      emittedAt: `2026-11-04T${String(hour++).padStart(2, "0")}:00:00.000Z`,
      ...over,
    });
    expect(await receiveArctic(db(), event)).toEqual({ ok: true, outcome: "taken" });
    return fileCall(db(), s.organisationId, ID, deps(answer));
  };
  const pageIn = async (spaceId: string) => (await db().select().from(pages).where(and(eq(pages.spaceId, spaceId), eq(pages.key, callKey(ID)), isNull(pages.trashedAt))))[0] ?? null;
  const page = () => pageIn(client);
  const history = (pageId: string) => db().select({ number: versions.number, markdown: versions.markdown, authorIds: versions.authorIds, channel: versions.channel }).from(versions).where(eq(versions.pageId, pageId)).orderBy(versions.number);
  const texts = async (pageId: string) => (await history(pageId)).map((v) => v.markdown ?? "");
  const now = async (pageId: string) => (await texts(pageId)).at(-1)!;
  /** A person saves the page with `change` made to its text. */
  const edit = async (pageId: string, change: (md: string) => string) => {
    const all = await history(pageId);
    const wrote = await writePage({ actor: person, organisationId: s.organisationId, pageId, baseVersion: all.at(-1)!.number, markdown: change(all.at(-1)!.markdown ?? ""), channel: "import", idempotencyKey: newId("job") });
    expect(wrote.ok).toBe(true);
  };
  const row = async (spaceId = client) => (await db().select().from(brainCallPages).where(and(eq(brainCallPages.organisationId, s.organisationId), eq(brainCallPages.meetingId, ID), eq(brainCallPages.spaceId, spaceId))))[0] ?? null;
  const suggestions = (pageId: string) => db().select().from(proposals).where(and(eq(proposals.pageId, pageId), eq(proposals.status, "open")));
  /** A person accepts every change of the brain's suggestion waiting on the page, as it is. */
  const acceptAll = async (pageId: string) => {
    const [waiting] = await suggestions(pageId);
    const changes = await db().select().from(proposalChanges).where(eq(proposalChanges.proposalId, waiting!.id));
    expect(await decideChanges({ actor: person, organisationId: s.organisationId, proposalId: waiting!.id, decisions: changes.map((c) => ({ number: c.number, hash: c.hash, decision: "accept" as const })) })).toMatchObject({ ok: true });
  };
  const agent = async () => {
    const identity = await brainIdentity(db(), s.organisationId, { env: STANDALONE, decide: allow });
    if (!identity.ok) throw new Error("no identity");
    return identity;
  };
  return { ...s, client, typeId: type!.id, northwind, deps, person, admin, send, pageIn, page, history, texts, now, edit, row, suggestions, acceptAll, agent };
}

const withTopic = (topic: string) => ({ summary: { ...SUMMARY, topics: ["Renewal timing", topic] } });
const noted = (md: string) => md.replace("## Action items", `${NOTE}\n\n## Action items`);

describe("a call sent again, onto a page a person wrote on", () => {
  it("a person's note is on the page after every later push, where they put it, and the brain's parts are brought up to date", async () => {
    const w = await world();
    await w.send();
    const page = (await w.page())!;
    await w.edit(page.id, noted);
    // Arctic's correction pass: the first re-send kept the note before this change too; the second dropped it.
    for (const topic of ["A pilot in the spring.", "Who signs the order.", "The new lead's start date."]) {
      expect(await w.send(withTopic(topic))).toMatchObject({ status: "filed", spaces: [w.client], notFiled: [] });
      const text = await w.now(page.id);
      expect(text).toContain(NOTE);
      expect(text).toContain(topic);
      expect(text.indexOf(NOTE)).toBeLessThan(text.indexOf("## Action items"));
      expect(text.indexOf(NOTE)).toBeGreaterThan(text.indexOf("Keep the current scope."));
    }
    const text = await w.now(page.id);
    // Each push replaced the last one's topic: the brain's own lines are the newest push's, with nothing left behind.
    expect(text).not.toContain("A pilot in the spring.");
    expect(text).not.toContain("Who signs the order.");
    expect(await w.suggestions(page.id)).toEqual([]);
    // The brain remembers its own text, never the person's line.
    const row = (await w.row())!;
    expect(row.filedMarkdown).toContain("The new lead's start date.");
    expect(row.filedMarkdown).not.toContain(NOTE);
  });

  it("a page nobody changed is replaced as before, and a push that renders the same writes no version", async () => {
    const w = await world();
    await w.send();
    const page = (await w.page())!;
    await w.send(withTopic("A pilot in the spring."));
    const identity = await w.agent();
    const two = await w.history(page.id);
    expect(two.map((v) => v.authorIds)).toEqual([[identity.userId], [identity.userId]]);
    expect(two[1]!.markdown).toBe((await w.row())!.filedMarkdown);
    // The same notes, with an inside attendee's address corrected: new content to Arctic, the same page here.
    expect(
      await w.send({
        ...withTopic("A pilot in the spring."),
        attendees: [
          { email: "ana@northwind.example", name: "Ana Lopez", external: true },
          { email: "sam@example.test", name: "Sam Seller", external: false },
        ],
      }),
    ).toMatchObject({ status: "filed", spaces: [w.client] });
    expect(await w.history(page.id)).toHaveLength(2);
    // And with a person's note on it too: nothing of the brain's changed, so nothing is written.
    await w.edit(page.id, noted);
    await w.send({ ...withTopic("A pilot in the spring."), attendees: [{ email: "ana@northwind.example", name: "Ana Lopez", external: true }, { email: "sam.seller@example.test", name: "Sam Seller", external: false }] });
    expect(await w.history(page.id)).toHaveLength(3);
    expect(await w.now(page.id)).toContain(NOTE);
  });

  it("where a person rewrote the passage Arctic then changed, theirs stays, the rest is brought up to date, and the brain's new text for it is a suggestion", async () => {
    const w = await world();
    await w.send();
    const page = (await w.page())!;
    const theirs = "Move the start to February, Ana said after the call.";
    await w.edit(page.id, (md) => noted(md).replace("Move the start to January.", theirs));
    // Arctic rewrites the decisions (the passage the person rewrote) and adds a topic (one they did not touch).
    const decisions = ["Move the start to January.", "Keep the current scope.", "Sign before the holidays."];
    expect(await w.send({ summary: { ...SUMMARY, decisions, topics: ["Renewal timing", "A pilot in the spring."] } })).toMatchObject({ status: "filed", spaces: [w.client], notFiled: [] });
    const text = await w.now(page.id);
    expect(text).toContain(theirs);
    expect(text).toContain(NOTE);
    expect(text).toContain("A pilot in the spring.");
    expect(text).not.toContain("Sign before the holidays.");
    // The brain's text for the passage waits as its own suggestion, on the version it just wrote.
    const identity = await w.agent();
    const waiting = await w.suggestions(page.id);
    expect(waiting).toHaveLength(1);
    expect(waiting[0]).toMatchObject({ proposerId: identity.userId, baseVersion: 3 });
    expect(waiting[0]!.markdown).toContain("Sign before the holidays.");
    expect(waiting[0]!.markdown).toContain(NOTE);
    expect(waiting[0]!.markdown).not.toContain(theirs);
    // The next push changes the passage again: still theirs on the page, and one suggestion, the newest.
    await w.send({ summary: { ...SUMMARY, decisions: [...decisions, "Ana signs."], topics: ["Renewal timing", "A pilot in the spring."] } });
    expect(await w.now(page.id)).toContain(theirs);
    const after = await w.suggestions(page.id);
    expect(after).toHaveLength(1);
    expect(after[0]!.markdown).toContain("Ana signs.");
    const [older] = await db().select({ status: proposals.status, markdown: proposals.markdown }).from(proposals).where(eq(proposals.id, waiting[0]!.id));
    expect(older).toEqual({ status: "withdrawn", markdown: null });
    // A person who takes the suggestion has the brain's passage, and their note still.
    await w.acceptAll(page.id);
    const taken = await w.now(page.id);
    expect(taken).toContain("Ana signs.");
    expect(taken).toContain(NOTE);
  });

  it("where AI only suggests, each later push is one suggestion that keeps the person's note and what the waiting one would have brought", async () => {
    const w = await world({ reach: "suggest" });
    await w.send();
    const [proposed] = await db().select().from(pageProposals).where(eq(pageProposals.spaceId, w.client));
    expect(await acceptPageProposal({ viewer: w.admin, proposalId: proposed!.id })).toMatchObject({ ok: true });
    const page = (await w.page())!;
    await w.edit(page.id, noted);
    await w.send(withTopic("A pilot in the spring."));
    // Nobody looked at it yet, and Arctic sends again: the newer suggestion says all of it.
    await w.send({ summary: { ...SUMMARY, decisions: [...SUMMARY.decisions, "Sign before the holidays."], topics: ["Renewal timing", "A pilot in the spring."] } });
    expect(await w.texts(page.id)).toHaveLength(2);
    const waiting = await w.suggestions(page.id);
    expect(waiting).toHaveLength(1);
    for (const said of [NOTE, "A pilot in the spring.", "Sign before the holidays."]) expect(waiting[0]!.markdown).toContain(said);
    await w.acceptAll(page.id);
    // Accepted as it was, the page is the brain's text and the person's note: the next push goes onto it cleanly.
    await w.send({ summary: { ...SUMMARY, decisions: [...SUMMARY.decisions, "Sign before the holidays."], topics: ["Renewal timing", "Who signs the order."] } });
    const [next] = await w.suggestions(page.id);
    expect(next!.markdown).toContain(NOTE);
    expect(next!.markdown).toContain("Who signs the order.");
    expect(next!.markdown).not.toContain("A pilot in the spring.");
  });
});

describe("a call page filed before the brain's text was remembered (0100)", () => {
  const forget = (w: Awaited<ReturnType<typeof world>>) => db().update(brainCallPages).set({ filedMarkdown: null }).where(eq(brainCallPages.organisationId, w.organisationId));

  it("one a person wrote on is brought up to date from the brain's own first versions, never replaced, and is remembered from then on", async () => {
    const w = await world();
    await w.send();
    const page = (await w.page())!;
    await w.edit(page.id, noted);
    await forget(w);
    await w.send(withTopic("A pilot in the spring."));
    expect(await w.now(page.id)).toContain(NOTE);
    expect(await w.now(page.id)).toContain("A pilot in the spring.");
    expect((await w.row())!.filedMarkdown).toContain("A pilot in the spring.");
  });

  it("one the brain already merged a person's note into (the version it last wrote holds their line) keeps the note", async () => {
    const w = await world();
    await w.send();
    const page = (await w.page())!;
    await w.edit(page.id, noted);
    await w.send(withTopic("A pilot in the spring."));
    // As every row was before 0100: the version the brain last wrote is known, its own text is not.
    await forget(w);
    expect((await w.row())!.filedVersion).toBe(3);
    await w.send(withTopic("Who signs the order."));
    expect(await w.now(page.id)).toContain(NOTE);
    // The brain's text of its second push is not known, only its first: the topics it changed then and changes again
    // now read as a passage both changed, so the new ones wait as a suggestion, the note in it.
    const [waiting] = await w.suggestions(page.id);
    expect(waiting!.markdown).toContain("Who signs the order.");
    expect(waiting!.markdown).toContain(NOTE);
    // Remembered from here on: the push after that goes onto the page itself.
    await w.acceptAll(page.id);
    await w.send(withTopic("The new lead's start date."));
    expect(await w.now(page.id)).toContain("The new lead's start date.");
    expect(await w.now(page.id)).toContain(NOTE);
    expect(await w.suggestions(page.id)).toEqual([]);
  });

  it("one only the brain wrote is replaced, and its text is remembered", async () => {
    const w = await world();
    await w.send();
    const page = (await w.page())!;
    await forget(w);
    await w.send(withTopic("A pilot in the spring."));
    const all = await w.history(page.id);
    expect(all).toHaveLength(2);
    expect(all[1]!.markdown).toBe((await w.row())!.filedMarkdown);
  });

  it("a page whose first version is a person's is never rewritten: the new text is a suggestion on it, and remembered", async () => {
    const w = await world();
    // A person made the call's page themselves, under its key, before the brain filed anything.
    const own = "My notes of the quarterly review.\n\nThey want a pilot.\n";
    const made = await createDocPage({ actor: w.person, viewer: w.admin, spaceId: w.client, parentId: null, title: "Quarterly review, my notes", markdown: own, idempotencyKey: newId("job"), mcpSessionId: "a-persons-own-session", pageKey: callKey(ID) });
    if (!made.ok) throw new Error(made.reason);
    expect(await w.send()).toMatchObject({ status: "filed", spaces: [w.client] });
    expect(await w.texts(made.pageId)).toHaveLength(1);
    expect(await w.now(made.pageId)).toContain("They want a pilot.");
    const waiting = await w.suggestions(made.pageId);
    expect(waiting).toHaveLength(1);
    expect(waiting[0]!.markdown).toContain("Keep the current scope.");
    expect((await w.row())!.filedMarkdown).toContain("Keep the current scope.");
    // The next push changes a line of the brain's text only: it goes onto the person's page beside what they wrote.
    await w.send(withTopic("A pilot in the spring."));
    expect(await w.now(made.pageId)).toContain("They want a pilot.");
  });

  it("refile never takes out what the brain's own text did not hold", () => {
    const filed = "Call on 4 Nov.\n\n## Topics\n\n- Renewal timing\n";
    const next = "Call on 4 Nov.\n\n## Topics\n\n- Renewal timing\n- A pilot\n";
    const live = `Call on 4 Nov.\n\n${NOTE}\n\n## Topics\n\n- Renewal timing\n\nA closing thought.\n`;
    expect(refile(filed, filed, next)).toEqual({ merged: next, clashed: null });
    const merged = refile(filed, live, next);
    expect(merged.clashed).toBeNull();
    for (const said of [NOTE, "A closing thought.", "- A pilot"]) expect(merged.merged).toContain(said);
    // The same passage changed on both sides: the person's stays, the brain's is beside it.
    const clash = refile(filed, live.replace("- Renewal timing", "- Renewal timing, and price"), next);
    expect(clash.merged).toContain("Renewal timing, and price");
    expect(clash.merged).not.toContain("A pilot");
    expect(clash.clashed).toContain("- A pilot");
    expect(clash.clashed).toContain(NOTE);
    // Nothing remembered: the page stays as it is, whatever it says.
    expect(refile(null, live, next)).toEqual({ merged: live, clashed: next });
  });
});

describe("forgetting and redaction take the brain's lines, and leave a person's", () => {
  /** A person types a line in the editor, and the session is cut by the sweep: the log names the agent too, whose version it began from. */
  async function typed(w: Awaited<ReturnType<typeof world>>, pageId: string, change: (md: string) => string) {
    await openSession(db(), pageId);
    await type({ organisationId: w.organisationId, pageId }, change(await w.now(pageId)), w.userId);
    await endSession(db(), pageId, { authorIds: [] });
  }

  it("a deletion keeps a line a person typed in a session cut under the agent's name too, and the page; Arctic's lines go from every version", async () => {
    const w = await world();
    await w.send();
    const page = (await w.page())!;
    await w.send(withTopic("A pilot in the spring."));
    await typed(w, page.id, noted);
    const identity = await w.agent();
    const cut = (await w.history(page.id)).at(-1)!;
    expect(cut.channel).toBe("editor");
    expect([...cut.authorIds].sort()).toEqual([identity.userId, w.userId].sort());
    await receiveArctic(db(), buildMeetingDeleted({ orgId: w.organisationId, meetingId: ID, emittedAt: "2026-11-05T09:00:00.000Z" }));
    expect(await forgetCall(db(), w.organisationId, ID, "2026-11-05T09:00:00.000Z")).toMatchObject({ trashed: 0 });
    expect(await w.page()).not.toBeNull();
    const after = await w.texts(page.id);
    expect(after.at(-1)).toContain(NOTE);
    for (const text of after) for (const arctic of ["Northwind wants the renewal", "Move the start to January.", "Keep the current scope.", "Send the revised plan.", "A pilot in the spring.", "They are hiring a new lead."]) expect(text).not.toContain(arctic);
    expect(await w.row()).toBeNull();
  });

  it("a redaction takes what Arctic took back from every version, from the brain's remembered text and from its waiting suggestion, and leaves the person's line", async () => {
    const w = await world();
    await w.send();
    const page = (await w.page())!;
    const theirs = "Move the start to February, Ana said after the call.";
    await typed(w, page.id, (md) => noted(md).replace("Move the start to January.", theirs));
    // A clash: the brain's new decisions wait as a suggestion, which holds the line Arctic is about to take back.
    await w.send({ summary: { ...SUMMARY, decisions: [...SUMMARY.decisions, "Offer ten per cent off."] } });
    expect((await w.suggestions(page.id))[0]!.markdown).toContain("Offer ten per cent off.");
    expect((await w.row())!.filedMarkdown).toContain("Offer ten per cent off.");
    // Arctic's owner redacts it.
    await w.send({ summary: { ...SUMMARY, decisions: [...SUMMARY.decisions, "Hold the price."] } });
    for (const text of await w.texts(page.id)) expect(text).not.toContain("Offer ten per cent off.");
    expect((await w.row())!.filedMarkdown).not.toContain("Offer ten per cent off.");
    const held = await db().select({ markdown: proposals.markdown, id: proposals.id }).from(proposals).where(eq(proposals.pageId, page.id));
    for (const p of held) expect(p.markdown ?? "").not.toContain("Offer ten per cent off.");
    const changes = await db().select({ base: proposalChanges.baseMarkdown, proposed: proposalChanges.proposedMarkdown }).from(proposalChanges).where(eq(proposalChanges.organisationId, w.organisationId));
    for (const c of changes) expect(`${c.base ?? ""}${c.proposed ?? ""}`).not.toContain("Offer ten per cent off.");
    const text = await w.now(page.id);
    expect(text).toContain(theirs);
    expect(text).toContain(NOTE);
  });

  it("a redaction wins over a person's line that repeats what was taken back, word for word", async () => {
    const w = await world();
    await w.send();
    const page = (await w.page())!;
    await w.edit(page.id, (md) => `${md}\nI agree: Move the start to January.\n`);
    await w.send({ summary: { ...SUMMARY, decisions: ["Keep the current scope."] } });
    for (const text of await w.texts(page.id)) expect(text).not.toContain("Move the start to January.");
    expect(await w.now(page.id)).toContain("I agree: [removed]");
  });

  it("a manager's purge of the page reaches the brain's remembered text", async () => {
    const w = await world();
    await w.send();
    const page = (await w.page())!;
    expect(await purgeDocText({ actorId: w.userId, organisationId: w.organisationId, pageId: page.id, text: "They are hiring a new lead.", versions: [1], reason: "said in confidence" })).toMatchObject({ ok: true });
    expect((await w.row())!.filedMarkdown).not.toContain("hiring a new lead");
    // The page and the brain's text still agree, so the next push replaces the page as it would have.
    await w.send(withTopic("A pilot in the spring."));
    expect(await w.suggestions(page.id)).toEqual([]);
    expect(await w.texts(page.id)).toHaveLength(2);
  });

  it("a deletion withdraws the brain's suggestion still waiting on the page, with its text", async () => {
    const w = await world();
    await w.send();
    const page = (await w.page())!;
    await w.edit(page.id, (md) => md.replace("Move the start to January.", "Move the start to February, Ana said."));
    await w.send({ summary: { ...SUMMARY, decisions: [...SUMMARY.decisions, "Sign before the holidays."] } });
    const [waiting] = await w.suggestions(page.id);
    expect(waiting!.markdown).toContain("Sign before the holidays.");
    await receiveArctic(db(), buildMeetingDeleted({ orgId: w.organisationId, meetingId: ID, emittedAt: "2026-11-05T09:00:00.000Z" }));
    await forgetCall(db(), w.organisationId, ID, "2026-11-05T09:00:00.000Z");
    const [gone] = await db().select({ status: proposals.status, markdown: proposals.markdown }).from(proposals).where(eq(proposals.id, waiting!.id));
    expect(gone).toEqual({ status: "withdrawn", markdown: null });
    expect(await w.now(page.id)).toContain("Move the start to February, Ana said.");
  });
});

describe("a page a person only accepted from the brain's proposal is the brain's own", () => {
  it("is trashed when its call is deleted, where the agent may, as a page only the brain wrote is", async () => {
    const w = await world({ reach: "suggest" });
    await w.send();
    const [proposed] = await db().select().from(pageProposals).where(eq(pageProposals.spaceId, w.client));
    expect(await acceptPageProposal({ viewer: w.admin, proposalId: proposed!.id })).toMatchObject({ ok: true });
    const page = (await w.page())!;
    // The type lets AI write again, and the agent edits there: what it may trash.
    await db().update(spaceTypes).set({ agents: "write" }).where(eq(spaceTypes.id, w.typeId));
    await receiveArctic(db(), buildMeetingDeleted({ orgId: w.organisationId, meetingId: ID, emittedAt: "2026-11-05T09:00:00.000Z" }));
    expect(await forgetCall(db(), w.organisationId, ID, "2026-11-05T09:00:00.000Z")).toMatchObject({ trashed: 1 });
    expect(await w.page()).toBeNull();
    for (const text of await w.texts(page.id)) expect(text).not.toContain("Keep the current scope.");
  });

  it("moves to its company's space when one appears, and no second page is made for the call", async () => {
    const w = await world();
    const [team] = await db().select({ typeId: spaces.typeId }).from(spaces).where(eq(spaces.id, w.spaceId));
    await setOrgBrain(db(), w.admin, "listen", { options: { unmatchedSpaceId: w.spaceId } });
    // The space for calls with no company takes AI's work as suggestions, and the brain's agent edits there.
    const identity = await w.agent();
    await db().update(spaceTypes).set({ agents: "suggest" }).where(eq(spaceTypes.id, team!.typeId!));
    await db().insert(spaceMembers).values({ organisationId: w.organisationId, spaceId: w.spaceId, userId: identity.userId, spaceRight: "edit" });
    // Fennec knows nobody on the call yet: it is proposed in the space for calls with no company, and a person accepts it.
    expect(await w.send({}, { companies: [] })).toMatchObject({ status: "filed", spaces: [w.spaceId] });
    const [proposed] = await db().select().from(pageProposals).where(eq(pageProposals.spaceId, w.spaceId));
    expect(await acceptPageProposal({ viewer: w.admin, proposalId: proposed!.id })).toMatchObject({ ok: true });
    const accepted = (await w.pageIn(w.spaceId))!;
    // Then Fennec files them under Northwind, whose space is there, and the brain may move a page that is its own.
    await setOrgBrain(db(), w.admin, "listen", { options: { makeSpaces: true } });
    expect(await fileCall(db(), w.organisationId, ID, w.deps())).toMatchObject({ status: "filed", spaces: [w.client] });
    const moved = (await w.page())!;
    expect(moved.id).toBe(accepted.id);
    expect(await w.pageIn(w.spaceId)).toBeNull();
    const everywhere = await db().select({ id: pages.id }).from(pages).where(and(eq(pages.organisationId, w.organisationId), eq(pages.key, callKey(ID))));
    expect(everywhere).toEqual([{ id: accepted.id }]);
    expect(await db().select({ spaceId: brainCallPages.spaceId, pageId: brainCallPages.pageId }).from(brainCallPages).where(eq(brainCallPages.organisationId, w.organisationId))).toEqual([{ spaceId: w.client, pageId: accepted.id }]);
    expect(await w.now(accepted.id)).toContain("cmp_northwind");
  });

  it("a page only proposed in the space for calls with no company is withdrawn when the call goes to its company's space: accepting it later makes no second page", async () => {
    const w = await world();
    const [team] = await db().select({ typeId: spaces.typeId }).from(spaces).where(eq(spaces.id, w.spaceId));
    await setOrgBrain(db(), w.admin, "listen", { options: { unmatchedSpaceId: w.spaceId } });
    // As on production: the agent is no member there, reads it as everyone does, and may only suggest.
    await db().update(spaceTypes).set({ agents: "suggest" }).where(eq(spaceTypes.id, team!.typeId!));
    expect(await w.send({}, { companies: [] })).toMatchObject({ status: "filed", spaces: [w.spaceId] });
    const [proposed] = await db().select().from(pageProposals).where(eq(pageProposals.spaceId, w.spaceId));
    expect(proposed).toMatchObject({ status: "open" });
    await setOrgBrain(db(), w.admin, "listen", { options: { makeSpaces: true } });
    expect(await fileCall(db(), w.organisationId, ID, w.deps())).toMatchObject({ status: "filed", spaces: [w.client] });
    expect(await w.page()).not.toBeNull();
    const [after] = await db().select({ status: pageProposals.status, markdown: pageProposals.markdown }).from(pageProposals).where(eq(pageProposals.id, proposed!.id));
    expect(after).toEqual({ status: "withdrawn", markdown: null });
    expect(await acceptPageProposal({ viewer: w.admin, proposalId: proposed!.id })).toMatchObject({ ok: false, reason: "closed" });
    expect(await db().select({ spaceId: brainCallPages.spaceId }).from(brainCallPages).where(eq(brainCallPages.organisationId, w.organisationId))).toEqual([{ spaceId: w.client }]);
  });

  it("a page a person accepted and then wrote on stays where it is, and the call gets its own page in its company's space", async () => {
    const w = await world();
    const [team] = await db().select({ typeId: spaces.typeId }).from(spaces).where(eq(spaces.id, w.spaceId));
    await setOrgBrain(db(), w.admin, "listen", { options: { unmatchedSpaceId: w.spaceId } });
    const identity = await w.agent();
    await db().update(spaceTypes).set({ agents: "suggest" }).where(eq(spaceTypes.id, team!.typeId!));
    await db().insert(spaceMembers).values({ organisationId: w.organisationId, spaceId: w.spaceId, userId: identity.userId, spaceRight: "edit" });
    await w.send({}, { companies: [] });
    const [proposed] = await db().select().from(pageProposals).where(eq(pageProposals.spaceId, w.spaceId));
    expect(await acceptPageProposal({ viewer: w.admin, proposalId: proposed!.id })).toMatchObject({ ok: true });
    const accepted = (await w.pageIn(w.spaceId))!;
    await w.edit(accepted.id, noted);
    await setOrgBrain(db(), w.admin, "listen", { options: { makeSpaces: true } });
    await fileCall(db(), w.organisationId, ID, w.deps());
    expect((await w.pageIn(w.spaceId))!.id).toBe(accepted.id);
    expect((await w.page())!.id).not.toBe(accepted.id);
    expect(await w.now(accepted.id)).toContain(NOTE);
  });
});

describe("the brain's own earlier copy in the space for calls with no company (product owner, 17 Nov 2026)", () => {
  /** As on production: the agent is no member of that space, reads it as everyone does, and may only suggest there. */
  async function accepted() {
    const w = await world();
    const [team] = await db().select({ typeId: spaces.typeId }).from(spaces).where(eq(spaces.id, w.spaceId));
    await setOrgBrain(db(), w.admin, "listen", { options: { unmatchedSpaceId: w.spaceId } });
    await db().update(spaceTypes).set({ agents: "suggest" }).where(eq(spaceTypes.id, team!.typeId!));
    expect(await w.send({}, { companies: [] })).toMatchObject({ status: "filed", spaces: [w.spaceId] });
    const [proposed] = await db().select().from(pageProposals).where(eq(pageProposals.spaceId, w.spaceId));
    expect(await acceptPageProposal({ viewer: w.admin, proposalId: proposed!.id })).toMatchObject({ ok: true });
    const copy = (await w.pageIn(w.spaceId))!;
    const identity = await w.agent();
    expect(await db().select().from(spaceMembers).where(and(eq(spaceMembers.spaceId, w.spaceId), eq(spaceMembers.userId, identity.userId)))).toEqual([]);
    await setOrgBrain(db(), w.admin, "listen", { options: { makeSpaces: true } });
    const trashedAt = async () => (await db().select({ trashedAt: pages.trashedAt }).from(pages).where(eq(pages.id, copy.id)))[0]!.trashedAt;
    return { ...w, copy, identity, trashedAt };
  }

  it("goes to the trash when the call is filed in its company's space: audited as the brain's act, the agent given no right, and the new page's history says where it went", async () => {
    const w = await accepted();
    const filed = await fileCall(db(), w.organisationId, ID, w.deps());
    expect(filed).toMatchObject({ status: "filed", spaces: [w.client], notFiled: [] });
    const page = (await w.page())!;
    expect(page.id).not.toBe(w.copy.id);
    expect(await w.trashedAt()).not.toBeNull();
    expect(await w.pageIn(w.spaceId)).toBeNull();
    // One live page for the call, with no link to a copy nobody kept.
    expect(await w.now(page.id)).not.toContain("An earlier page of these notes");
    const [made] = await db().select({ note: versions.note }).from(versions).where(eq(versions.pageId, page.id));
    expect(made!.note).toContain("An earlier copy, filed before its company had a space here, went to the trash of the space it was in.");
    const [said] = await db().select().from(audit).where(and(eq(audit.organisationId, w.organisationId), eq(audit.action, "brain.call_copy_trashed")));
    expect(said).toMatchObject({ actorId: w.identity.userId, subjectKind: "page", subjectId: w.copy.id, detail: { meetingId: ID, spaceId: w.spaceId, filedAs: page.id, filedIn: w.client } });
    expect(said!.reason).toContain("filed in its company's space");
    // In the changes feed as the agent's, under the run's session; and the agent is still no member there.
    const [change] = await db().select().from(pageChanges).where(and(eq(pageChanges.pageId, w.copy.id), eq(pageChanges.change, "trashed")));
    expect(change).toMatchObject({ actorIds: [w.identity.userId], mcpSessionId: filed.status === "filed" ? filed.runId : "" });
    expect(await db().select().from(spaceMembers).where(and(eq(spaceMembers.spaceId, w.spaceId), eq(spaceMembers.userId, w.identity.userId)))).toEqual([]);
    // A person restores it for 30 days, and a restored page is theirs: the next push leaves it, and links it.
    await restorePage(db(), w.admin, w.copy.id);
    await w.send(withTopic("A pilot in the spring."));
    expect(await w.trashedAt()).toBeNull();
    expect(await w.now(page.id)).toContain(`[is kept here](/p/${w.copy.id})`);
  });

  it("is still reached in the trash by a redaction and by the call's deletion", async () => {
    const w = await accepted();
    await fileCall(db(), w.organisationId, ID, w.deps());
    expect(await w.trashedAt()).not.toBeNull();
    expect((await w.texts(w.copy.id))[0]).toContain("Move the start to January.");
    await w.send({ summary: { ...SUMMARY, decisions: ["Keep the current scope."] } });
    for (const text of await w.texts(w.copy.id)) expect(text).not.toContain("Move the start to January.");
    expect((await w.texts(w.copy.id))[0]).toContain("Keep the current scope.");
    await receiveArctic(db(), buildMeetingDeleted({ orgId: w.organisationId, meetingId: ID, emittedAt: "2026-11-05T09:00:00.000Z" }));
    await forgetCall(db(), w.organisationId, ID, "2026-11-05T09:00:00.000Z");
    for (const text of await w.texts(w.copy.id)) for (const arctic of ["Keep the current scope.", "Northwind wants the renewal", "Send the revised plan."]) expect(text).not.toContain(arctic);
  });

  it("undoing the brain's run takes back the page it wrote and leaves the copy in the trash, for a person to restore", async () => {
    const w = await accepted();
    const filed = await fileCall(db(), w.organisationId, ID, w.deps());
    if (filed.status !== "filed") throw new Error("not filed");
    const page = (await w.page())!;
    expect(await revertSession({ id: w.userId, organisationId: w.organisationId, role: "admin", kind: "person" }, { sessionId: filed.runId, idempotencyKey: newId("job") })).toMatchObject({ ok: true });
    expect(await w.page()).toBeNull();
    expect((await db().select({ trashedAt: pages.trashedAt }).from(pages).where(eq(pages.id, page.id)))[0]!.trashedAt).not.toBeNull();
    expect(await w.trashedAt()).not.toBeNull();
    await restorePage(db(), w.admin, w.copy.id);
    expect((await w.pageIn(w.spaceId))!.id).toBe(w.copy.id);
  });

  const touches: Array<{ what: string; touch: (w: Awaited<ReturnType<typeof accepted>>) => Promise<unknown> }> = [
    { what: "a person's line", touch: (w) => w.edit(w.copy.id, noted) },
    { what: "a comment", touch: async (w) => expect((await addComment({ actor: w.person, organisationId: w.organisationId, pageId: w.copy.id, body: "We can go to 30% on renewal.", anchor: { kind: "page" }, idempotencyKey: newId("job") })).ok).toBe(true) },
    {
      what: "a share link",
      touch: async (w) => {
        await setAllowOutsideSharing(db(), w.admin, w.spaceId, true);
        expect(await createShare(db(), w.admin, w.copy.id, { kind: "link", version: "latest", expiresInDays: null, password: null, verify: false, label: "For the client" })).toMatchObject({ ok: true });
      },
    },
  ];

  it.each(touches)("with $what on it, it is left exactly as it is, and the company's page links to it", async ({ touch }) => {
    const w = await accepted();
    await touch(w);
    const before = await w.texts(w.copy.id);
    expect(await fileCall(db(), w.organisationId, ID, w.deps())).toMatchObject({ status: "filed", spaces: [w.client] });
    expect(await w.trashedAt()).toBeNull();
    expect(await w.texts(w.copy.id)).toEqual(before);
    expect(await db().select().from(audit).where(and(eq(audit.organisationId, w.organisationId), eq(audit.action, "brain.call_copy_trashed")))).toEqual([]);
    const page = (await w.page())!;
    expect(await w.now(page.id)).toContain(`An earlier page of these notes, with what people added to it, [is kept here](/p/${w.copy.id}).`);
    // The link is the brain's own line: a later push keeps it, and a redaction never takes it for Arctic's.
    await w.send({ summary: { ...SUMMARY, decisions: ["Keep the current scope."] } });
    expect(await w.now(page.id)).toContain(`[is kept here](/p/${w.copy.id})`);
  });

  it("with the setting off, nothing is trashed: the install behaves as before", async () => {
    const w = await accepted();
    await setOrgBrain(db(), w.admin, "listen", { options: { makeSpaces: false } });
    expect(await w.send(withTopic("A pilot in the spring."))).toMatchObject({ status: "filed", spaces: [w.client] });
    expect(await w.page()).not.toBeNull();
    expect(await w.trashedAt()).toBeNull();
  });
});

describe("what a person accepts from the brain is marked as outside text, as what the brain writes is", () => {
  const marks = async (pageId: string) => (await db().select({ number: versions.number, source: untrustedSources.source }).from(versions).leftJoin(untrustedSources, eq(untrustedSources.versionId, versions.id)).where(eq(versions.pageId, pageId)).orderBy(versions.number)).map((v) => v.source);

  it("a call's proposed page, and the brain's suggestion on it: each accepted version is marked as a transcript's; a person's own version is not", async () => {
    const w = await world({ reach: "suggest" });
    await w.send();
    const [proposed] = await db().select().from(pageProposals).where(eq(pageProposals.spaceId, w.client));
    expect(await acceptPageProposal({ viewer: w.admin, proposalId: proposed!.id })).toMatchObject({ ok: true });
    const page = (await w.page())!;
    await w.edit(page.id, noted);
    await w.send(withTopic("A pilot in the spring."));
    await w.acceptAll(page.id);
    expect(await marks(page.id)).toEqual(["transcript", null, "transcript"]);
  });
});

describe("a redaction does not wait for a re-send to be filed", () => {
  it("a proposed call page still waiting loses what Arctic took back at once, with call notes switched off since", async () => {
    const w = await world({ reach: "suggest" });
    await w.send();
    const [proposed] = await db().select().from(pageProposals).where(eq(pageProposals.spaceId, w.client));
    expect(proposed!.markdown).toContain("Move the start to January.");
    await setOrgBrain(db(), w.admin, "listen", { on: false });
    expect(await w.send({ summary: { ...SUMMARY, decisions: ["Keep the current scope."] } })).toMatchObject({ status: "waiting", waitingFor: "switched-off" });
    const held = await db().select({ status: pageProposals.status, markdown: pageProposals.markdown }).from(pageProposals).where(eq(pageProposals.spaceId, w.client));
    expect(held).toHaveLength(1);
    expect(held[0]!.status).toBe("open");
    expect(held[0]!.markdown).not.toContain("Move the start to January.");
    expect(held[0]!.markdown).toContain("Keep the current scope.");
    expect((await w.row())!.filedMarkdown).not.toContain("Move the start to January.");
  });
});

