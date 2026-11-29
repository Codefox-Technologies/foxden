/**
 * The gate's engine against the database (design §11.4, §17's "the gate, every step kind, with lost,
 * duplicated and reordered events, and with the source unreachable"; docs/gate.md): every built-in kind
 * taken in order by one invitee and not by another; whom each step opens the room for; a source outside
 * Library through a fake adapter, with its events lost, duplicated and reordered, unreachable and too slow;
 * and reconciliation before a gated item after a gap, on a schedule and synchronously.
 */
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/lib/db/client";
import { gateEvents, gateStates, roomEvents } from "@/lib/db/schema";
import { itemById, itemView } from "@/lib/rooms/deliver";
import { roomActivity } from "@/lib/rooms/visits/activity";
import { codeIn, fakeSource, mailbox, seedGateWorld, type GateWorld, type Mailbox } from "@/lib/test/gate";
import { decide } from "./decide";
import { gateView } from "./engine";
import { applyFact } from "./events";
import { addStep, decideApproval, waitingAsks } from "./manage";
import { reconcileDue } from "./reconcile";
import { STEPS } from "./steps";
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

const taker = (who: "a" | "b"): Taker => ({ room: g.room, invitee: g[who], visit: null });
const ask = (who: "a" | "b", opts: Parameters<typeof decide>[2] = {}) => decide(db(), { room: g.room, invitee: g[who], item: { id: g.item } }, opts);
const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000);

describe("every built-in kind, in the gate's order", () => {
  it("opens the gate for the one person who took each step, and for nobody else", async () => {
    const owner = g.owner;
    await addStep(db(), owner, g.room.id, "accept-terms", { pageId: g.terms, version: "", statement: "", askAgain: "on" });
    await addStep(db(), owner, g.room.id, "verify-email", { addresses: "", domains: "apex.test" });
    await addStep(db(), owner, g.room.id, "answer-questions", { questions: JSON.stringify([{ label: "What are you looking for?", type: "short", required: true }]) });
    await addStep(db(), owner, g.room.id, "owner-approval", { approverId: "" });

    const kinds = async () => (await gateView(db(), g.room, g.a.id)).current?.step.kind ?? null;
    expect(await ask("a")).toEqual({ open: false, reason: "locked" });
    expect(await kinds()).toBe("accept-terms");
    // A step out of order is refused: the current one is the terms.
    const verify = (await gateView(db(), g.room, g.a.id)).steps[1]!.step.id;
    expect(await requestGateCode(db(), taker("a"), verify, "willem@apex.test")).toMatchObject({ ok: false });

    const terms = (await gateView(db(), g.room, g.a.id)).steps[0]!.step.id;
    expect(await acceptTermsAs(db(), taker("a"), terms, { name: "Willem de Klerk", agreed: false })).toMatchObject({ ok: false });
    expect(await acceptTermsAs(db(), taker("a"), terms, { name: "Willem de Klerk", agreed: true })).toEqual({ ok: true });
    expect(await kinds()).toBe("verify-email");

    // A code to an address the step covers; another domain is refused.
    expect(await requestGateCode(db(), taker("a"), verify, "willem@elsewhere.test")).toMatchObject({ ok: false });
    expect(await requestGateCode(db(), taker("a"), verify, "w.de.klerk@mail.apex.test")).toMatchObject({ ok: true });
    await box.deliver();
    const code = codeIn(box.last("w.de.klerk@mail.apex.test")!.text)!;
    expect(await checkGateCode(db(), taker("a"), verify, "w.de.klerk@mail.apex.test", code)).toMatchObject({ ok: true, email: "w.de.klerk@mail.apex.test" });
    expect(await kinds()).toBe("answer-questions");

    const questions = (await gateView(db(), g.room, g.a.id)).steps[2]!;
    const qid = (questions.config as { questions: Array<{ id: string }> }).questions[0]!.id;
    expect(await answerAs(db(), taker("a"), questions.step.id, new Map())).toMatchObject({ ok: false });
    expect(await answerAs(db(), taker("a"), questions.step.id, new Map([[qid, "The pricing"]]))).toEqual({ ok: true });
    expect(await kinds()).toBe("owner-approval");

    const approval = (await gateView(db(), g.room, g.a.id)).steps[3]!.step.id;
    expect(await askToBeLetIn(db(), taker("a"), approval, "Joining from finance.")).toEqual({ ok: true });
    expect((await gateView(db(), g.room, g.a.id)).current!.state).toEqual({ state: "waiting", on: "Ada Lovelace" });
    expect(await ask("a")).toEqual({ open: false, reason: "locked" });
    const [waiting] = await waitingAsks(db(), g.room);
    expect(waiting).toMatchObject({ name: "Willem de Klerk", ask: { note: "Joining from finance." } });
    await decideApproval(db(), owner, waiting!.ask.id, "approved");

    expect(await ask("a")).toEqual({ open: true });
    const item = (await itemById(db(), g.room, g.item))!;
    expect(await itemView(db(), g.room, g.a, item)).toMatchObject({ state: "open", cut: "open" });
    // Every one of those steps was Willem's alone.
    expect(await ask("b")).toEqual({ open: false, reason: "locked" });
    expect((await gateView(db(), g.room, g.b.id)).current?.step.kind).toBe("accept-terms");
    expect(await itemView(db(), g.room, g.b, item)).toMatchObject({ state: "open", cut: "locked" });

    // Letting him in mailed him, without a link (his is in his invitation, and never kept).
    await box.deliver();
    const mail = box.last("willem@apex.test")!;
    expect(mail.subject).toBe('You can open the rest of "Apex Rigging: the proposal"');
    expect(mail.text).not.toMatch(/\/r\//);
    // What he did is in the room's log.
    const kindsLogged = (await db().select({ kind: roomEvents.kind }).from(roomEvents).where(and(eq(roomEvents.roomId, g.room.id), eq(roomEvents.inviteeId, g.a.id)))).map((r) => r.kind);
    expect(kindsLogged).toEqual(expect.arrayContaining(["gate.accepted", "gate.verified", "gate.answered", "gate.asked", "gate.approved"]));
    // The owner's timeline shows him accepting the terms (an NDA is the room's record of who agreed).
    expect((await roomActivity(db(), g.room)).timeline).toEqual(expect.arrayContaining([expect.objectContaining({ kind: "accept", name: "Willem de Klerk", item: null })]));
  });
});

describe("a source outside Library, through a fake adapter", () => {
  it("everyone: once its signatory's document is done, the room opens for every invitee", async () => {
    const fake = fakeSource();
    const kinds = [...STEPS, fake.kind];
    const id = await addStep(db(), g.owner, g.room.id, fake.kind.kind, {}, kinds);
    expect((await gateView(db(), g.room, g.a.id, { kinds })).steps[0]!.step.opensFor).toBe("everyone");
    expect(await ask("a", { kinds })).toMatchObject({ open: false });
    const step = { id, organisationId: g.room.organisationId, roomId: g.room.id };
    fake.truth.set("", { done: true, why: "completed" });
    expect(await applyFact(db(), { step, inviteeId: null }, { done: true, why: "completed", at: new Date() }, { source: "fake-sign", id: "evt-1" })).toBe("applied");
    expect(await ask("a", { kinds })).toEqual({ open: true });
    expect(await ask("b", { kinds })).toEqual({ open: true });
  });

  it("each person: a document done for one invitee opens the room for that invitee only", async () => {
    const fake = fakeSource();
    const kinds = [...STEPS, fake.kind];
    const id = await addStep(db(), g.owner, g.room.id, fake.kind.kind, { opensFor: "each_person" }, kinds);
    const step = { id, organisationId: g.room.organisationId, roomId: g.room.id };
    fake.truth.set(g.a.id, { done: true });
    await applyFact(db(), { step, inviteeId: g.a.id }, { done: true, at: new Date() }, { source: "fake-sign", id: "evt-a" });
    expect(await ask("a", { kinds })).toEqual({ open: true });
    expect(await ask("b", { kinds })).toMatchObject({ open: false });
  });

  it("absorbs a duplicated event and never lets an older one undo a newer state", async () => {
    const fake = fakeSource();
    const kinds = [...STEPS, fake.kind];
    const id = await addStep(db(), g.owner, g.room.id, fake.kind.kind, {}, kinds);
    const t = { step: { id, organisationId: g.room.organisationId, roomId: g.room.id }, inviteeId: null };
    const base = Date.now() - 60 * 60_000;
    const at = (m: number) => new Date(base + m * 60_000);
    fake.truth.set("", { done: false, why: "voided" });
    expect(await applyFact(db(), t, { done: true, why: "completed", at: at(1) }, { source: "fake-sign", id: "completed-1" })).toBe("applied");
    expect(await applyFact(db(), t, { done: true, why: "completed", at: at(1) }, { source: "fake-sign", id: "completed-1" })).toBe("duplicate");
    expect(await applyFact(db(), t, { done: false, why: "voided", at: at(3) }, { source: "fake-sign", id: "voided-1" })).toBe("applied");
    // A completion from before the void, arriving after it (reordered), changes nothing.
    expect(await applyFact(db(), t, { done: true, why: "completed", at: at(2) }, { source: "fake-sign", id: "completed-2" })).toBe("older");
    const [state] = await db().select().from(gateStates).where(eq(gateStates.stepId, id));
    expect(state).toMatchObject({ done: false, why: "voided" });
    const events = await db().select({ id: gateEvents.sourceId, applied: gateEvents.applied }).from(gateEvents).where(eq(gateEvents.stepId, id));
    expect(events.sort((x, y) => x.id.localeCompare(y.id))).toEqual([
      { id: "completed-1", applied: true },
      { id: "completed-2", applied: false },
      { id: "voided-1", applied: true },
    ]);
    // At one instant, a closing fact wins.
    expect(await applyFact(db(), t, { done: true, at: at(4) }, { source: "fake-sign", id: "completed-3" })).toBe("applied");
    expect(await applyFact(db(), t, { done: false, at: at(4) }, { source: "fake-sign", id: "voided-2" })).toBe("applied");
    expect(await applyFact(db(), t, { done: true, at: at(4) }, { source: "fake-sign", id: "completed-4" })).toBe("older");
    expect(await ask("a", { kinds })).toMatchObject({ open: false });
  });

  it("a void whose event was lost is caught by the schedule and by the read before a gated item", async () => {
    const fake = fakeSource();
    const kinds = [...STEPS, fake.kind];
    const id = await addStep(db(), g.owner, g.room.id, fake.kind.kind, {}, kinds);
    const t = { step: { id, organisationId: g.room.organisationId, roomId: g.room.id }, inviteeId: null };
    await applyFact(db(), t, { done: true, why: "completed", at: minutesAgo(90) }, { source: "fake-sign", id: "completed" }, minutesAgo(90));
    // Voided at the source; the event never came. The last confirmation is 90 minutes old: a gap.
    fake.truth.set("", { done: false, why: "voided" });
    expect(await ask("a", { kinds })).toMatchObject({ open: false });
    expect(fake.reads).toBe(1);
    expect((await db().select().from(gateStates).where(eq(gateStates.stepId, id)))[0]).toMatchObject({ done: false, why: "voided" });

    // Signed again, its event lost too: the schedule reads it and opens the room again.
    fake.truth.set("", { done: true, why: "completed" });
    await db().update(gateStates).set({ confirmedAt: minutesAgo(60) }).where(eq(gateStates.stepId, id));
    expect(await reconcileDue(db(), { kinds })).toEqual({ read: 1, failed: 0 });
    expect(fake.reads).toBe(2);
    expect(await ask("a", { kinds })).toEqual({ open: true });
    // Confirmed just now: the next view asks nothing.
    expect(fake.reads).toBe(2);
    expect(await reconcileDue(db(), { kinds })).toEqual({ read: 0, failed: 0 });
  });

  it("an unreachable source means locked, and so does one slower than the budget", async () => {
    const fake = fakeSource();
    const kinds = [...STEPS, fake.kind];
    const id = await addStep(db(), g.owner, g.room.id, fake.kind.kind, {}, kinds);
    const t = { step: { id, organisationId: g.room.organisationId, roomId: g.room.id }, inviteeId: null };
    await applyFact(db(), t, { done: true, at: minutesAgo(90) }, { source: "fake-sign", id: "completed" }, minutesAgo(90));
    fake.mode = "throw";
    expect(await ask("a", { kinds })).toEqual({ open: false, reason: "unavailable" });
    expect((await db().select().from(gateStates).where(eq(gateStates.stepId, id)))[0]).toMatchObject({ done: true, failures: 1, lastError: `${fake.kind.kind}: connect ECONNREFUSED` });
    fake.mode = "hang";
    const started = Date.now();
    expect(await decide(db(), { room: g.room, invitee: g.a, item: { id: g.item } }, { kinds })).toMatchObject({ open: false });
    const view = await gateView(db(), g.room, g.a.id, { kinds, reconcile: { budgetMs: 150 } });
    expect(view.decision).toEqual({ open: false, reason: "unconfirmed" });
    expect(view.steps[0]!.state).toEqual({ state: "locked", why: "unconfirmed" });
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(await reconcileDue(db(), { kinds, budgetMs: 100 })).toEqual({ read: 1, failed: 1 });
    // A source not set up is never asked: locked "not connected".
    fake.connected = false;
    fake.mode = "ok";
    const reads = fake.reads;
    expect((await gateView(db(), g.room, g.a.id, { kinds, reconcile: true })).steps[0]!.state).toEqual({ state: "locked", why: "not-connected" });
    expect(fake.reads).toBe(reads);
  });
});
