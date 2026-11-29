/**
 * docs/gate.md's state table, one test per cell, each named by its cell. What a step's state is for one
 * invitee given what is recorded, and what the gate then decides for a gated item.
 */
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/lib/db/client";
import { audit, gateAcceptances, gateAnswers, gateApprovals, gateStates, gateSteps, gateVerifications, pages, roomItems, versions } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { itemById, itemView, liveItems } from "@/lib/rooms/deliver";
import { addItem, updateItem } from "@/lib/rooms/items";
import { updateRoomSettings } from "@/lib/rooms/rooms";
import { codeIn, fakeSource, mailbox, seedGateWorld, type GateWorld, type Mailbox } from "@/lib/test/gate";
import { seedPerson } from "@/lib/test/shell-factories";
import { writePage } from "@/lib/write/write";
import { decide } from "./decide";
import { gateView, itemDecision, liveSteps, type GateView } from "./engine";
import { applyFact } from "./events";
import { addStep, decideApproval, itemsOpeningAfter, publishTerms, removeStep, setItemOpens, updateStep } from "./manage";
import { itemOpens } from "./opens";
import { STEPS } from "./steps";
import type { StepState } from "./steps/step";
import { acceptTermsAs, answerAs, askToBeLetIn, checkGateCode, requestGateCode, type Taker } from "./visit";

vi.hoisted(() => {
  process.env.RESEND_API_KEY = "re_test_not_a_key";
  process.env.LIBRARY_EMAIL_FROM = "Library <library@example.test>";
});

const db = () => getDb();
let box: Mailbox;
let g: GateWorld;
beforeAll(async () => {
  box = await mailbox();
});
afterAll(() => box.close());
beforeEach(async () => {
  g = await seedGateWorld();
});

const taker = (who: "a" | "b", visit: Taker["visit"] = null): Taker => ({ room: g.room, invitee: g[who], visit });
const view = (who: "a" | "b" = "a", opts: Parameters<typeof gateView>[3] = {}): Promise<GateView> => gateView(db(), g.room, g[who].id, opts);
const stateOf = async (who: "a" | "b" = "a", n = 0, opts: Parameters<typeof gateView>[3] = {}): Promise<StepState> => (await view(who, opts)).steps[n]!.state;
const decision = (who: "a" | "b" = "a", opts: Parameters<typeof decide>[2] = {}) => decide(db(), { room: g.room, invitee: g[who], item: { id: g.item } }, opts);
const served = async (who: "a" | "b" = "a") => {
  const v = await itemView(db(), g.room, g[who], (await itemById(db(), g.room, g.item))!);
  return v.state === "open" ? v.cut : v.state;
};
const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000);

const terms = (over: Record<string, string> = {}) => addStep(db(), g.owner, g.room.id, "accept-terms", { pageId: g.terms, version: "1", statement: "", askAgain: "on", ...over });
const verify = (over: Record<string, string> = {}) => addStep(db(), g.owner, g.room.id, "verify-email", { addresses: "", domains: "", ...over });
const questions = (qs: unknown[]) => addStep(db(), g.owner, g.room.id, "answer-questions", { questions: JSON.stringify(qs) });
const approval = (approverId = "") => addStep(db(), g.owner, g.room.id, "owner-approval", { approverId });
const accepted = (stepId: string, who: "a" | "b" = "a") => acceptTermsAs(db(), taker(who), stepId, { name: g[who].name, agreed: true });
const configOf = async (stepId: string) => (await db().select().from(gateSteps).where(eq(gateSteps.id, stepId)))[0]!.config as Record<string, unknown>;
const verified = (stepId: string, email: string, who: "a" | "b" = "a") =>
  db().insert(gateVerifications).values({ id: newId("gvf"), organisationId: g.room.organisationId, roomId: g.room.id, stepId, inviteeId: g[who].id, email });
const newTermsVersion = () =>
  writePage({ actor: { id: g.owner.id, kind: "person" }, organisationId: g.org.id, pageId: g.terms, baseVersion: 2, markdown: "# Confidentiality\n\nThree years now.", channel: "import", idempotencyKey: newId("job") });

describe("the gate", () => {
  it("G1: no live steps keeps every gated item shut, its locked cut shown", async () => {
    expect(await decision()).toEqual({ open: false, reason: "no-steps" });
    expect(await served()).toBe("locked");
  });

  it("G2: every live step done for this person opens it, and the open cut is served", async () => {
    await accepted(await terms());
    expect(await decision()).toEqual({ open: true });
    expect(await served()).toBe("open");
  });

  it("G3: a step not done keeps it shut, and the next step is the first not done", async () => {
    const first = await terms();
    // Adding a step pins the item to the one before it (O4): here it is set to need both.
    await setItemOpens(db(), g.owner, g.item, { stepId: await verify() });
    await accepted(first);
    const v = await view();
    expect(v.decision).toEqual({ open: false, reason: "locked" });
    expect(v.current?.step.kind).toBe("verify-email");
    expect(await served()).toBe("locked");
  });

  it("G4: a removed step counts for nothing", async () => {
    const first = await terms();
    const second = await verify();
    await accepted(first);
    await removeStep(db(), g.owner, second);
    expect(await decision()).toEqual({ open: true });
  });

  it("G5: a step of a kind this Library does not know is locked", async () => {
    await db().insert(gateSteps).values({ id: newId("gst"), organisationId: g.room.organisationId, roomId: g.room.id, position: 1, kind: "a-later-kind", opensFor: "everyone", createdBy: g.owner.id });
    expect(await stateOf()).toEqual({ state: "locked", why: "unknown-kind" });
    expect(await decision()).toEqual({ open: false, reason: "locked" });
  });

  it("G6: a step whose configuration does not hold is locked", async () => {
    const id = await terms();
    await db().update(gateSteps).set({ config: { pageId: g.terms } }).where(eq(gateSteps.id, id));
    expect(await stateOf()).toEqual({ state: "locked", why: "not-ready" });
  });

  it("G7: someone not invited to this room has a shut gate with nothing to take", async () => {
    await accepted(await terms());
    const other = await gateView(db(), { ...g.room, id: newId("rom") }, g.a.id);
    expect(other).toMatchObject({ steps: [], open: false, current: null });
  });

  it("G8: a person's step cannot be set to open the room for everyone", async () => {
    for (const kind of ["accept-terms", "verify-email", "answer-questions", "owner-approval"])
      await expect(addStep(db(), g.owner, g.room.id, kind, { pageId: g.terms, questions: '[{"label":"Why?"}]', opensFor: "everyone" })).rejects.toThrow(/only for the person who takes it/);
  });
});

describe("accept terms", () => {
  it("T1: not accepted is theirs to take", async () => {
    await terms();
    expect(await stateOf()).toEqual({ state: "todo" });
  });

  it("T2: accepting the published version is done for that person only", async () => {
    await accepted(await terms());
    expect(await stateOf("a")).toMatchObject({ state: "done" });
    expect(await stateOf("b")).toEqual({ state: "todo" });
  });

  it("T3: a newer version published, with ask again on, asks again", async () => {
    const id = await terms();
    await accepted(id);
    await newTermsVersion();
    // Saved is not published: it still counts until the owner publishes it.
    expect(await stateOf()).toMatchObject({ state: "done" });
    expect(await publishTerms(db(), g.owner, id)).toBe(3);
    expect(await stateOf()).toEqual({ state: "todo" });
    await accepted(id);
    expect(await stateOf()).toMatchObject({ state: "done" });
  });

  it("T4: a newer version published, with ask again off, keeps it done", async () => {
    const id = await terms({ askAgain: "" });
    await accepted(id);
    await newTermsVersion();
    await publishTerms(db(), g.owner, id);
    expect(await stateOf()).toMatchObject({ state: "done" });
  });

  it("T5: terms that cannot be shown lock the step, and accepting is refused", async () => {
    const id = await terms();
    await db().update(pages).set({ trashedAt: new Date() }).where(eq(pages.id, g.terms));
    expect(await stateOf()).toEqual({ state: "locked", why: "not-ready" });
    expect(await accepted(id)).toMatchObject({ ok: false });
  });

  it("T6: the record holds the version, its digest, the words agreed to, the typed name, the address and whether a code proved it", async () => {
    const id = await terms({ statement: "I accept these terms for my company." });
    await acceptTermsAs(db(), taker("a"), id, { name: "  Willem   de Klerk ", agreed: true });
    await acceptTermsAs(db(), taker("b", { email: "zia@apex.test", passwordOk: false }), id, { name: "Zia Naidoo", agreed: true });
    const rows = await db().select().from(gateAcceptances).where(eq(gateAcceptances.stepId, id));
    const a = rows.find((r) => r.inviteeId === g.a.id)!;
    expect(a).toMatchObject({ version: 1, statement: "I accept these terms for my company.", name: "Willem de Klerk", email: "willem@apex.test", emailVerified: false, pageId: g.terms });
    expect(a.textSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(rows.find((r) => r.inviteeId === g.b.id)).toMatchObject({ email: "zia@apex.test", emailVerified: true });
  });
});

describe("verify an email address", () => {
  it("V1: not verified is theirs to take", async () => {
    await verify();
    expect(await stateOf()).toEqual({ state: "todo" });
  });

  it("V2: with no list, a code to the address they were invited at; no other", async () => {
    const id = await verify();
    expect(await requestGateCode(db(), taker("a"), id, "someone@else.test")).toMatchObject({ ok: true, email: "willem@apex.test" });
    await box.deliver();
    expect(await checkGateCode(db(), taker("a"), id, null, codeIn(box.last("willem@apex.test")!.text)!)).toMatchObject({ ok: true });
    expect(await stateOf()).toMatchObject({ state: "done" });
    expect(await stateOf("b")).toEqual({ state: "todo" });
  });

  it("V3: with a list, a code to an address it covers; one it does not is refused", async () => {
    const id = await verify({ addresses: "willem.private@home.test", domains: "apex.co.za" });
    expect(await requestGateCode(db(), taker("a"), id, "willem@apex.test")).toMatchObject({ ok: false });
    expect(await requestGateCode(db(), taker("a"), id, "w@legal.apex.co.za")).toMatchObject({ ok: true });
    await box.deliver();
    expect(await checkGateCode(db(), taker("a"), id, "w@legal.apex.co.za", codeIn(box.last("w@legal.apex.co.za")!.text)!)).toMatchObject({ ok: true, email: "w@legal.apex.co.za" });
    expect(await stateOf()).toMatchObject({ state: "done" });
  });

  it("V4: lists narrowed since no longer cover the address, so it asks again", async () => {
    const id = await verify({ domains: "apex.co.za" });
    await verified(id, "w@apex.co.za");
    expect(await stateOf()).toMatchObject({ state: "done" });
    await updateStep(db(), g.owner, id, { addresses: "", domains: "apex.test" });
    expect(await stateOf()).toEqual({ state: "todo" });
  });

  it("V5: a domain the room blocks later undoes it", async () => {
    const id = await verify({ domains: "apex.test" });
    await verified(id, "w@mail.apex.test");
    expect(await stateOf()).toMatchObject({ state: "done" });
    await updateRoomSettings(db(), g.owner, g.room.id, { name: g.room.name, preparedFor: "", contactEmail: "", expiresOn: "", verifyEveryVisit: false, allowedDomains: "", blockedDomains: "mail.apex.test", selfInvite: false, retentionDays: "" });
    g.room = { ...g.room, blockedDomains: ["mail.apex.test"] };
    expect(await stateOf()).toEqual({ state: "todo" });
  });
});

describe("answer questions", () => {
  const asked = [
    { label: "What are you looking for?", type: "short", required: true },
    { label: "Which team?", type: "choice", options: ["Finance", "Legal"], required: false },
  ];
  const answerFor = async (id: string, values: string[]) => {
    const qs = (await configOf(id)).questions as Array<{ id: string }>;
    return answerAs(db(), taker("a"), id, new Map(values.map((v, n) => [qs[n]!.id, v])));
  };

  it("Q1: not answered is theirs to take", async () => {
    await questions(asked);
    expect(await stateOf()).toEqual({ state: "todo" });
  });

  it("Q2: every required question answered is done, and each is kept as it was asked", async () => {
    const id = await questions(asked);
    expect(await answerFor(id, ["The pricing", ""])).toEqual({ ok: true });
    expect(await stateOf()).toMatchObject({ state: "done" });
    const [row] = await db().select().from(gateAnswers).where(eq(gateAnswers.stepId, id));
    expect(row!.answers.map((a) => [a.label, a.value])).toEqual([["What are you looking for?", "The pricing"], ["Which team?", ""]]);
  });

  it("Q3: a required question added since asks again, for that one", async () => {
    const id = await questions(asked);
    await answerFor(id, ["The pricing", "Legal"]);
    const before = (await configOf(id)).questions as unknown[];
    await updateStep(db(), g.owner, id, { questions: JSON.stringify([...before, { label: "When do you decide?", type: "short", required: true }]) });
    expect(await stateOf()).toEqual({ state: "todo" });
  });

  it("Q4: a required question left blank, or a choice not offered, is refused and nothing is kept", async () => {
    const id = await questions(asked);
    expect(await answerFor(id, ["", "Legal"])).toMatchObject({ ok: false });
    expect(await answerFor(id, ["The pricing", "Sales"])).toMatchObject({ ok: false });
    expect(await db().select().from(gateAnswers).where(eq(gateAnswers.stepId, id))).toEqual([]);
  });
});

describe("owner approval", () => {
  const latestAsk = async (id: string) => (await db().select().from(gateApprovals).where(eq(gateApprovals.stepId, id)))[0]!;

  it("A1: not asked is theirs to take", async () => {
    await approval();
    expect(await stateOf()).toEqual({ state: "todo" });
  });

  it("A2: asked waits on whom the step names, the owner unless it names someone", async () => {
    const id = await approval();
    await askToBeLetIn(db(), taker("a"), id, "");
    expect(await stateOf()).toEqual({ state: "waiting", on: "Ada Lovelace" });
    // A second ask while one waits is refused: it is not theirs to take.
    expect(await askToBeLetIn(db(), taker("a"), id, "")).toMatchObject({ ok: false });
  });

  it("A3: let in is done, for that person, and mailed to them", async () => {
    const id = await approval();
    await askToBeLetIn(db(), taker("a"), id, "");
    await decideApproval(db(), g.owner, (await latestAsk(id)).id, "approved");
    expect(await stateOf("a")).toMatchObject({ state: "done" });
    expect(await stateOf("b")).toEqual({ state: "todo" });
    await box.deliver();
    expect(box.last("willem@apex.test")?.subject).toContain("You can open the rest");
  });

  it("A4: declined is refused, and they cannot ask again", async () => {
    const id = await approval();
    await askToBeLetIn(db(), taker("a"), id, "");
    await decideApproval(db(), g.owner, (await latestAsk(id)).id, "declined");
    expect(await stateOf()).toEqual({ state: "refused" });
    expect(await askToBeLetIn(db(), taker("a"), id, "")).toMatchObject({ ok: false });
    expect(await decision()).toEqual({ open: false, reason: "locked" });
  });

  it("A5: a decision changed stands as it was last made", async () => {
    const id = await approval();
    await askToBeLetIn(db(), taker("a"), id, "");
    const ask = (await latestAsk(id)).id;
    await decideApproval(db(), g.owner, ask, "declined");
    await decideApproval(db(), g.owner, ask, "approved");
    expect(await stateOf()).toMatchObject({ state: "done" });
    await decideApproval(db(), g.owner, ask, "declined");
    expect(await stateOf()).toEqual({ state: "refused" });
  });

  it("A6: someone the step does not name, who does not manage the room, cannot decide", async () => {
    const id = await approval();
    await askToBeLetIn(db(), taker("a"), id, "");
    const outsider = await seedPerson(g.org, { name: "Not in the space" });
    await expect(decideApproval(db(), outsider, (await latestAsk(id)).id, "approved")).rejects.toThrow();
    expect(await stateOf()).toMatchObject({ state: "waiting" });
  });
});

describe("not connected yet", () => {
  it("N1: signing a document in Corsac is locked, not connected", async () => {
    await addStep(db(), g.owner, g.room.id, "corsac-sign", {});
    expect(await stateOf()).toEqual({ state: "locked", why: "not-connected" });
    expect((await view()).steps[0]!.step.opensFor).toBe("everyone");
  });

  it("N2: the deal's own document from Fennec is locked, not connected", async () => {
    await addStep(db(), g.owner, g.room.id, "deal-document", { opensFor: "each_person" });
    expect(await stateOf()).toEqual({ state: "locked", why: "not-connected" });
    expect((await view()).steps[0]!.step.opensFor).toBe("each_person");
  });
});

describe("a source outside Library", () => {
  const sourced = async (opensFor: "everyone" | "each_person" = "everyone") => {
    const fake = fakeSource();
    const kinds = [...STEPS, fake.kind];
    const id = await addStep(db(), g.owner, g.room.id, fake.kind.kind, { opensFor }, kinds);
    return { fake, kinds, target: (inviteeId: string | null) => ({ step: { id, organisationId: g.room.organisationId, roomId: g.room.id }, inviteeId }), id };
  };

  it("S1: everyone, done, opens it for every invitee", async () => {
    const s = await sourced();
    s.fake.truth.set("", { done: true });
    await applyFact(db(), s.target(null), { done: true, at: new Date() }, { source: "test", id: "1" });
    expect([await decision("a", { kinds: s.kinds }), await decision("b", { kinds: s.kinds })]).toEqual([{ open: true }, { open: true }]);
  });

  it("S2: each person, done for one, opens it for that one only", async () => {
    const s = await sourced("each_person");
    s.fake.truth.set(g.a.id, { done: true });
    await applyFact(db(), s.target(g.a.id), { done: true, at: new Date() }, { source: "test", id: "1" });
    expect([await decision("a", { kinds: s.kinds }), (await decision("b", { kinds: s.kinds })).open]).toEqual([{ open: true }, false]);
  });

  it("S3: no state yet is asked of the source, and nothing there keeps it shut", async () => {
    const s = await sourced();
    expect(await decision("a", { kinds: s.kinds })).toEqual({ open: false, reason: "locked" });
    expect(s.fake.reads).toBe(1);
    expect(await stateOf("a", 0, { kinds: s.kinds })).toEqual({ state: "waiting", on: null });
  });

  it("S4: confirmed within the interval, its state stands and nothing is asked", async () => {
    const s = await sourced();
    await applyFact(db(), s.target(null), { done: true, at: new Date() }, { source: "test", id: "1" });
    s.fake.truth.set("", { done: false });
    expect(await decision("a", { kinds: s.kinds })).toEqual({ open: true });
    expect(s.fake.reads).toBe(0);
  });

  it("S4b: not done yet, it is asked again after half a minute, so a document signed since opens the room at once", async () => {
    const s = await sourced();
    await applyFact(db(), s.target(null), { done: false, at: new Date() }, { source: "test", id: "1" });
    s.fake.truth.set("", { done: true, why: "completed" });
    expect(await decision("a", { kinds: s.kinds })).toEqual({ open: false, reason: "locked" });
    expect(s.fake.reads).toBe(0);
    await db().update(gateStates).set({ confirmedAt: new Date(Date.now() - 31_000) }).where(eq(gateStates.stepId, s.id));
    expect(await decision("a", { kinds: s.kinds })).toEqual({ open: true });
    expect(s.fake.reads).toBe(1);
  });

  it("S5: after a gap, the source's answer is the state", async () => {
    const s = await sourced();
    await applyFact(db(), s.target(null), { done: false, at: minutesAgo(60) }, { source: "test", id: "1" }, minutesAgo(60));
    s.fake.truth.set("", { done: true, why: "completed" });
    expect(await decision("a", { kinds: s.kinds })).toEqual({ open: true });
    expect((await db().select().from(gateStates).where(eq(gateStates.stepId, s.id)))[0]).toMatchObject({ done: true, why: "completed" });
  });

  it("S6: after a gap, a source that throws is unavailable, whatever it said before", async () => {
    const s = await sourced();
    await applyFact(db(), s.target(null), { done: true, at: minutesAgo(60) }, { source: "test", id: "1" }, minutesAgo(60));
    s.fake.mode = "throw";
    expect(await decision("a", { kinds: s.kinds })).toEqual({ open: false, reason: "unavailable" });
  });

  it("S7: after a gap, a source slower than the budget is unconfirmed", async () => {
    const s = await sourced();
    await applyFact(db(), s.target(null), { done: true, at: minutesAgo(60) }, { source: "test", id: "1" }, minutesAgo(60));
    s.fake.mode = "hang";
    const v = await view("a", { kinds: s.kinds, reconcile: { budgetMs: 100 } });
    expect(v.decision).toEqual({ open: false, reason: "unconfirmed" });
  });

  it("S8: a source not set up is never asked, and is locked not connected", async () => {
    const s = await sourced();
    s.fake.connected = false;
    expect(await stateOf("a", 0, { kinds: s.kinds, reconcile: true })).toEqual({ state: "locked", why: "not-connected" });
    expect(s.fake.reads).toBe(0);
  });

  it("S9: a newer closing event shuts it", async () => {
    const s = await sourced();
    await applyFact(db(), s.target(null), { done: true, at: minutesAgo(2) }, { source: "test", id: "completed" });
    expect(await applyFact(db(), s.target(null), { done: false, why: "voided", at: minutesAgo(1) }, { source: "test", id: "voided" })).toBe("applied");
    expect((await decision("a", { kinds: s.kinds })).open).toBe(false);
  });

  it("S10: an older event arriving after a newer one changes nothing", async () => {
    const s = await sourced();
    await applyFact(db(), s.target(null), { done: false, why: "voided", at: minutesAgo(1) }, { source: "test", id: "voided" });
    expect(await applyFact(db(), s.target(null), { done: true, at: minutesAgo(2) }, { source: "test", id: "completed" })).toBe("older");
    expect((await decision("a", { kinds: s.kinds })).open).toBe(false);
  });

  it("S11: the same event twice is absorbed", async () => {
    const s = await sourced();
    expect(await applyFact(db(), s.target(null), { done: true, at: minutesAgo(1) }, { source: "test", id: "completed" })).toBe("applied");
    expect(await applyFact(db(), s.target(null), { done: true, at: minutesAgo(1) }, { source: "test", id: "completed" })).toBe("duplicate");
  });

  it("S12: done and undone at the same instant is shut", async () => {
    const s = await sourced();
    const at = minutesAgo(1);
    await applyFact(db(), s.target(null), { done: false, at }, { source: "test", id: "voided" });
    expect(await applyFact(db(), s.target(null), { done: true, at }, { source: "test", id: "completed" })).toBe("older");
    expect((await decision("a", { kinds: s.kinds })).open).toBe(false);
  });
});

describe("each item opens after a step of its own (0044)", () => {
  const servedOf = async (itemId: string, who: "a" | "b" = "a") => {
    const v = await itemView(db(), g.room, g[who], (await itemById(db(), g.room, itemId))!);
    return v.state === "open" ? v.cut : v.state;
  };
  const opensOf = async (itemId: string) => (await db().select({ gated: roomItems.gated, step: roomItems.opensAfterStepId }).from(roomItems).where(eq(roomItems.id, itemId)))[0]!;
  const second = () => addItem(db(), g.owner, g.room.id, { pageId: g.doc, version: "latest", title: "Working with us", gated: true });

  it("O1: an item counts only the steps up to its own; one after step 2 stays shut once step 1 is done", async () => {
    const one = await terms();
    const two = await verify();
    const later = await second();
    await setItemOpens(db(), g.owner, g.item, { stepId: one });
    await setItemOpens(db(), g.owner, later, { stepId: two });
    expect(await servedOf(g.item)).toBe("locked");
    await accepted(one);
    expect(await servedOf(g.item)).toBe("open");
    expect(await servedOf(later)).toBe("locked");
    // The gate's whole decision, and the item's from the same view, agree with what is served.
    const v = await view();
    expect(v.decision.open).toBe(false);
    expect(itemDecision(v, { opensAfterStepId: one })).toEqual({ open: true });
    expect(itemDecision(v, { opensAfterStepId: two })).toEqual({ open: false, reason: "locked" });
    // Each person's own: Zia has done nothing.
    expect(await servedOf(g.item, "b")).toBe("locked");
  });

  it("O2: an item naming no step needs every live step, as every item did before 0044", async () => {
    const one = await terms();
    await verify();
    await db().update(roomItems).set({ opensAfterStepId: null }).where(eq(roomItems.id, g.item));
    await accepted(one);
    expect(await servedOf(g.item)).toBe("locked");
    expect(itemDecision(await view(), { opensAfterStepId: null })).toEqual({ open: false, reason: "locked" });
    expect(itemDecision(await view(), {})).toEqual({ open: false, reason: "locked" });
  });

  it("O3: a named step no longer live falls back to every live step, and with none left the item is shut", async () => {
    const one = await terms();
    const two = await verify();
    await setItemOpens(db(), g.owner, g.item, { stepId: one });
    await accepted(one);
    expect(await servedOf(g.item)).toBe("open");
    // The step taken out behind the engine's back (no re-pinning): the item now needs every live step.
    await db().update(gateSteps).set({ removedAt: new Date(), removedBy: g.owner.id }).where(eq(gateSteps.id, one));
    expect(await opensOf(g.item)).toEqual({ gated: true, step: one });
    expect(await servedOf(g.item)).toBe("locked");
    expect(itemDecision(await view(), { opensAfterStepId: one })).toEqual({ open: false, reason: "locked" });
    await db().update(gateSteps).set({ removedAt: new Date(), removedBy: g.owner.id }).where(eq(gateSteps.id, two));
    expect(itemDecision(await view(), { opensAfterStepId: one })).toEqual({ open: false, reason: "no-steps" });
    expect(await servedOf(g.item)).toBe("locked");
  });

  it("O4: adding a step first pins the items on every step to the step that was last, so they open when they did", async () => {
    const one = await terms();
    expect(await opensOf(g.item)).toEqual({ gated: true, step: null });
    const two = await verify();
    expect(await opensOf(g.item)).toEqual({ gated: true, step: one });
    await accepted(one);
    expect(await servedOf(g.item)).toBe("open");
    // The first step pinned nothing (there was no step before it); the second pinned the one item.
    const details = (await db().select({ detail: audit.detail }).from(audit).where(and(eq(audit.action, "room.gate_step_added"), eq(audit.subjectId, g.room.id)))).map((r) => r.detail as { pinned: number; stepId: string });
    expect(details.find((d) => d.stepId === one)?.pinned).toBe(0);
    expect(details.find((d) => d.stepId === two)?.pinned).toBe(1);
    // An item not gated is never pinned; nor is one already on a step.
    const open = await addItem(db(), g.owner, g.room.id, { pageId: g.doc, version: "latest", title: "Open to all" });
    await approval();
    expect(await opensOf(open)).toEqual({ gated: false, step: null });
    expect(await opensOf(g.item)).toEqual({ gated: true, step: one });
  });

  it("O5: removing a step re-pins its items to the next live step, or to every step left when it was the last", async () => {
    const one = await terms();
    const two = await verify();
    const three = await approval();
    await setItemOpens(db(), g.owner, g.item, { stepId: two });
    expect((await itemsOpeningAfter(db(), g.room, two)).map((i) => i.id)).toEqual([g.item]);
    await removeStep(db(), g.owner, two);
    expect(await opensOf(g.item)).toEqual({ gated: true, step: three });
    await removeStep(db(), g.owner, three);
    expect(await opensOf(g.item)).toEqual({ gated: true, step: null });
    await accepted(one);
    expect(await servedOf(g.item)).toBe("open");
  });

  it("O6: an item gated with no live step is locked for everyone, which the owner is told; now, after a step, or nobody", async () => {
    const steps = async () => (await liveSteps(db(), g.room)).map((s) => ({ id: s.id, kind: s.kind }));
    const row = async () => (await liveItems(db(), g.room)).find((i) => i.id === g.item)!;
    expect(itemOpens(await row(), await steps())).toEqual({ kind: "nobody" });
    expect(await servedOf(g.item)).toBe("locked");
    const one = await terms();
    expect(itemOpens(await row(), await steps())).toMatchObject({ kind: "after", step: { id: one }, at: 0, named: false, nda: true, approval: false });
    await setItemOpens(db(), g.owner, g.item, "now");
    expect(await opensOf(g.item)).toEqual({ gated: false, step: null });
    expect(itemOpens(await row(), await steps())).toEqual({ kind: "now" });
    expect(await servedOf(g.item)).toBe("open");
  });

  it("O7: after the NDA uses the room's NDA step, or makes starter terms in the room's space; after you approve stays last", async () => {
    // No step at all: starter terms, written as a doc in the room's space, accepted like any terms.
    const nda = await setItemOpens(db(), g.owner, g.item, "nda");
    expect(nda.added).toBe(nda.stepId);
    const [step] = await liveSteps(db(), g.room);
    expect(step).toMatchObject({ id: nda.stepId, kind: "accept-terms" });
    const doc = (await db().select().from(pages).where(eq(pages.id, (step!.config as { pageId: string }).pageId)))[0]!;
    expect(doc).toMatchObject({ spaceId: g.space.id, title: "Confidentiality terms", kind: "doc" });
    const [v1] = await db().select({ markdown: versions.markdown }).from(versions).where(eq(versions.pageId, doc.id));
    expect(v1?.markdown).toContain("What we share in this room is confidential.");
    // A second item after the NDA reuses it; after you approve adds an approval at the end.
    const later = await second();
    expect(await setItemOpens(db(), g.owner, later, "nda")).toEqual({ stepId: nda.stepId, added: null });
    const approve = await setItemOpens(db(), g.owner, later, "approval");
    expect((await liveSteps(db(), g.room)).map((s) => s.kind)).toEqual(["accept-terms", "owner-approval"]);
    await accepted(nda.stepId!);
    expect(await servedOf(g.item)).toBe("open");
    expect(await servedOf(later)).toBe("locked");
    expect(await setItemOpens(db(), g.owner, g.item, "approval")).toEqual({ stepId: approve.stepId, added: null });
    expect(await servedOf(g.item)).toBe("locked");
  });

  it("O8: an NDA made after an approval goes before it; and a step from another room is refused", async () => {
    const approve = await setItemOpens(db(), g.owner, g.item, "approval");
    const later = await second();
    const nda = await setItemOpens(db(), g.owner, later, "nda");
    expect((await liveSteps(db(), g.room)).map((s) => s.id)).toEqual([nda.stepId, approve.stepId]);
    // The approval stays last, so the item after it now needs the NDA too (never less than it did), and is asked for in that order.
    expect((await askToBeLetIn(db(), taker("a"), approve.stepId!, "")).ok).toBe(false);
    await accepted(nda.stepId!);
    expect(await servedOf(later)).toBe("open");
    expect(await servedOf(g.item)).toBe("locked");
    expect((await askToBeLetIn(db(), taker("a"), approve.stepId!, "")).ok).toBe(true);
    const [ask] = await db().select().from(gateApprovals).where(eq(gateApprovals.stepId, approve.stepId!));
    await decideApproval(db(), g.owner, ask!.id, "approved");
    expect(await servedOf(g.item)).toBe("open");
    const other = await seedGateWorld();
    const theirs = await addStep(db(), other.owner, other.room.id, "owner-approval", { approverId: "" });
    await expect(setItemOpens(db(), g.owner, g.item, { stepId: theirs })).rejects.toThrow(/not in the gate/);
    await expect(db().update(roomItems).set({ opensAfterStepId: theirs }).where(eq(roomItems.id, g.item))).rejects.toThrow();
  });

  it("O9: an item no longer gated opens after no step, and the database refuses one that names a step while open", async () => {
    const one = await terms();
    await setItemOpens(db(), g.owner, g.item, { stepId: one });
    const base = { title: "The proposal", summary: "", slug: "the-proposal", aliases: "", downloadAlias: "", downloadName: "", downloads: true, watermark: false, print: true, isHome: false };
    await updateItem(db(), g.owner, g.item, { ...base, gated: false });
    expect(await opensOf(g.item)).toEqual({ gated: false, step: null });
    await expect(db().update(roomItems).set({ opensAfterStepId: one }).where(eq(roomItems.id, g.item))).rejects.toThrow();
    await updateItem(db(), g.owner, g.item, { ...base, gated: true });
    expect(await opensOf(g.item)).toEqual({ gated: true, step: null });
  });
});
