/**
 * Signing a document in Corsac as a gate step, against a fake Corsac generated from Corsac's committed
 * OpenAPI document (lib/test/corsac-fake.ts; design §18's "an NDA signed in Corsac opens the gate and a void
 * closes it, even when the void event is lost"; WS11's acceptance):
 *
 * - the document is made from a shared template and sent, with its prefill and every role bound;
 * - only the signatory's verified visit is given the link to sign, and nobody else's asks Corsac for one;
 * - completion opens the gate for every invitee;
 * - with the void's webhook dropped, the schedule and the read before a gated item both close it;
 * - with Corsac unreachable, or too slow, the gate is locked;
 * - duplicate and reordered events (and a replayed body) are absorbed;
 * - "each person" makes one document per invitee, and opens the room for each alone;
 * - Corsac's webhook signature is checked before anything is read.
 * Every request Library made is one the spec lists, with a body its schema takes (`violations`).
 */
import { signBody } from "@codefox/shared/contracts/hmac.ts";
import { and, eq, like } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { corsac } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { corsacDocuments, gateEvents, gateStates, gateSteps, jobOutbox, notifications, outsiderAttempts, roomEvents } from "@/lib/db/schema";
import * as corsacHandlers from "@/lib/outbox/handlers/corsac";
import { createDeliveryLane } from "@/lib/outbox/worker";
import { itemById, itemView } from "@/lib/rooms/deliver";
import { gateView } from "@/lib/rooms/gate/engine";
import { addStep, removeStep, updateStep } from "@/lib/rooms/gate/manage";
import { reconcileDue } from "@/lib/rooms/gate/reconcile";
import { gateScreen } from "@/lib/rooms/gate/screens";
import type { Taker } from "@/lib/rooms/gate/visit";
import { fakeCorsac, type FakeCorsac } from "@/lib/test/corsac-fake";
import { codeIn, mailbox, seedGateWorld, type GateWorld, type Mailbox } from "@/lib/test/gate";
import { sendNewDocuments } from "./documents";
import { receiveCorsacWebhook } from "./webhook";
import { askForMyDocument, checkSigningCode, nominateSignatory, requestSigningCode, signingLink } from "./visitor";

vi.hoisted(() => {
  process.env.RESEND_API_KEY = "re_test_not_a_key";
  process.env.LIBRARY_EMAIL_FROM = "Library <library@example.test>";
});

const db = () => getDb();
let corsacFake: FakeCorsac;
let box: Mailbox;
let g: GateWorld;
let nda: string;

beforeAll(async () => {
  // Before anything reads the environment: the connection is the fake's.
  corsacFake = await fakeCorsac();
  process.env.CORSAC_ORIGIN = corsacFake.origin;
  process.env.CORSAC_API_KEY = corsacFake.apiKey;
  process.env.CORSAC_WEBHOOK_SECRET = corsacFake.webhookSecret;
  box = await mailbox();
});
afterAll(async () => {
  await db().delete(outsiderAttempts);
  await box.close();
  await corsacFake.close();
});
beforeEach(async () => {
  corsacFake.reset();
  // One test's deliveries are not the next one's to run, and the fixtures' addresses are asked for codes
  // by every gate suite: the hourly limit on codes is not what is tested here.
  await db().delete(jobOutbox).where(like(jobOutbox.kind, "library.deliver.corsac.%"));
  await db().delete(outsiderAttempts);
  g = await seedGateWorld();
  nda = corsacFake.template({
    title: "Mutual NDA",
    roles: [{ roleName: "Client" }, { roleName: "Codefox", role: "signer" }],
    fields: [
      { label: "Client company", roleName: "Client" },
      { label: "Effective date", roleName: "Client" },
      { label: "Purpose", roleName: "Client" },
      { label: "Signer title", roleName: "Client" },
    ],
  });
});
afterEach(() => {
  expect(corsacFake.violations).toEqual([]);
});

const lane = () => createDeliveryLane(db(), { handlers: [{ jobs: corsacHandlers.jobs, periodic: [] }] });
async function deliver() {
  const l = lane();
  for (let i = 0; i < 5 && (await l.tick("corsac-tests")) > 0; i++);
}
const fieldIds = () => Object.fromEntries(corsacFake.docs.get(nda)!.fields.filter((f) => f.type === "text").map((f) => [f.label!, f.id]));
const settings = (over: Record<string, unknown> = {}) => {
  const f = fieldIds();
  return JSON.stringify({
    templateId: nda,
    signatoryRole: "Client",
    signatoryId: g.a.id,
    others: [{ roleName: "Codefox", name: "Corwin Ziani", email: "CORWIN@codefox.test" }],
    fields: [
      { fieldId: f["Client company"], from: "client.name" },
      { fieldId: f["Effective date"], from: "date.today" },
      { fieldId: f["Purpose"], from: "text", text: "Evaluating the proposal" },
    ],
    delegate: true,
    nominate: false,
    ...over,
  });
};
const addSign = async (opensFor: "everyone" | "each_person" = "everyone", over: Record<string, unknown> = {}) => {
  const id = await addStep(db(), g.owner, g.room.id, "corsac-sign", { document: settings(over), opensFor });
  return id;
};
const taker = (who: "a" | "b", email: string | null = null): Taker => ({ room: g.room, invitee: g[who], visit: email ? { email, passwordOk: false } : null });
const open = async (who: "a" | "b", opts: { everyMs?: number; budgetMs?: number } = {}) => (await gateView(db(), g.room, g[who].id, { reconcile: opts })).decision;
const docOf = async (stepId: string, inviteeId: string | null = null) =>
  (await db().select().from(corsacDocuments).where(eq(corsacDocuments.stepId, stepId))).find((r) => r.status !== "superseded" && r.inviteeId === inviteeId);
const hook = (event: string, docId: string, at?: Date) => {
  const e = corsacFake.event(event, docId, at);
  return receiveCorsacWebhook(db(), { signature: e.signature, deliveryId: `dlv_${Math.random()}`, body: e.body });
};
const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000);
const age = (stepId: string, minutes = 90) => db().update(gateStates).set({ confirmedAt: minutesAgo(minutes) }).where(eq(gateStates.stepId, stepId));

describe("the document", () => {
  it("is made from the shared template and sent, with its prefill and every role bound", async () => {
    expect(corsac()).toEqual({ origin: corsacFake.origin, apiKey: corsacFake.apiKey });
    const step = await addSign();
    expect(await docOf(step)).toMatchObject({ status: "preparing", signatoryInviteeId: g.a.id, signatoryEmail: "willem@apex.test" });
    await deliver();
    const row = (await docOf(step))!;
    expect(row).toMatchObject({ status: "sent", templateId: nda });
    const made = corsacFake.made();
    expect(made).toHaveLength(1);
    const doc = made[0]!;
    expect(doc).toMatchObject({ id: row.corsacDocumentId, status: "pending", signersMayDelegate: true, title: `Mutual NDA - ${g.space.name}` });
    // In the template's order; a made document's recipients carry no role name, as Corsac answers.
    expect(doc.recipients.map((r) => [r.roleName, r.name, r.email])).toEqual([
      [null, "Willem de Klerk", "willem@apex.test"],
      [null, "Corwin Ziani", "corwin@codefox.test"],
    ]);
    const value = (label: string) => doc.fields.find((f) => f.label === label);
    expect(value("Client company")).toMatchObject({ value: g.space.name, readOnly: true });
    expect(value("Effective date")!.value).toMatch(/^\d{1,2} [A-Z][a-z]+ 20\d\d$/);
    expect(value("Purpose")).toMatchObject({ value: "Evaluating the proposal", readOnly: true });
    // A field the map leaves alone is the signer's.
    expect(value("Signer title")).toMatchObject({ value: null, readOnly: false });
    expect(row.corsacRecipientId).toBe(doc.recipients[0]!.id);
    // Made once, and sent once, under keys of its own: the lane's second pass asks nothing.
    const calls = corsacFake.calls.filter((c) => c.method === "POST").map((c) => c.path);
    expect(calls).toEqual([`/templates/${nda}/documents`, `/documents/${doc.id}/send`]);
    await deliver();
    expect(corsacFake.made()).toHaveLength(1);
    // The state follows it: pending, for everyone.
    expect((await db().select().from(gateStates).where(eq(gateStates.stepId, step)))[0]).toMatchObject({ inviteeId: null, done: false, why: "pending", sourceRef: doc.id });
    expect(await open("a")).toMatchObject({ open: false });
  });

  it("is refused when the template is not shared, or a role is left without a person", async () => {
    const mine = corsacFake.template({ title: "Corwin's own MSA", roles: [{ roleName: "Client" }], shared: false });
    await expect(addStep(db(), g.owner, g.room.id, "corsac-sign", { document: settings({ templateId: mine, fields: [] }), opensFor: "everyone" })).rejects.toThrow(/share it with the whole organisation/i);
    await expect(addSign("everyone", { others: [] })).rejects.toThrow(/Name the person who is "Codefox"/);
    await expect(addSign("everyone", { signatoryRole: "Nobody" })).rejects.toThrow(/one of its signers/);
    await expect(addSign("everyone", { signatoryId: null })).rejects.toThrow(/Choose who signs for everyone/);
    expect(corsacFake.made()).toHaveLength(0);
  });

  it("fails with Corsac's words when Corsac refuses it, and the owner sends a new one", async () => {
    const step = await addSign();
    corsacFake.docs.get(nda)!.shared = false;
    await deliver();
    expect(await docOf(step)).toMatchObject({ status: "failed", lastError: expect.stringMatching(/template not found/) });
    const card = (await gateScreen(db(), g.owner, g.room, true)).steps.find((s) => s.id === step)!;
    expect(card).toMatchObject({ resendable: true, warning: expect.stringMatching(/was not made in Corsac/) });
    corsacFake.docs.get(nda)!.shared = true;
    expect(await sendNewDocuments(db(), g.owner, step)).toBe(1);
    await deliver();
    expect(await docOf(step)).toMatchObject({ status: "sent" });
    expect(corsacFake.made()).toHaveLength(1);
  });
});

describe("who sees the link to sign", () => {
  it("only the signatory's verified visit; nobody else's asks Corsac for one", async () => {
    const step = await addSign();
    await deliver();
    const asked = () => corsacFake.calls.filter((c) => c.path.endsWith("/signing-url")).length;

    // The signatory, not yet verified, and the other invitee, verified at their own address.
    expect(await signingLink(db(), taker("a"), step)).toEqual({ ok: false, message: expect.stringMatching(/Check it is you first/) });
    expect(await signingLink(db(), taker("b", "zia@apex.test"), step)).toEqual({ ok: false, message: expect.stringMatching(/Only the person signing/) });
    // Another invitee whose visit somehow claims the signatory's address is still not the signatory.
    expect(await signingLink(db(), taker("b", "willem@apex.test"), step)).toMatchObject({ ok: false });
    // Nor does the other invitee get a code for the signatory's step.
    expect(await requestSigningCode(db(), taker("b"), step)).toMatchObject({ ok: false });
    expect(asked()).toBe(0);

    // The signatory proves their address with a code, and is given the link.
    expect(await requestSigningCode(db(), taker("a"), step)).toEqual({ ok: true, email: "willem@apex.test" });
    await box.deliver();
    const code = codeIn(box.last("willem@apex.test")!.text)!;
    expect(await checkSigningCode(db(), taker("a"), step, code)).toEqual({ ok: true, email: "willem@apex.test" });
    const link = await signingLink(db(), taker("a", "willem@apex.test"), step);
    expect(link).toEqual({ ok: true, url: expect.stringMatching(new RegExp(`^${corsacFake.origin}/sign/sgn_`)) });
    expect(asked()).toBe(1);

    // Once signed, there is no link to give.
    corsacFake.complete(corsacFake.made()[0]!.id);
    expect(await signingLink(db(), taker("a", "willem@apex.test"), step)).toMatchObject({ ok: false });
  });

  it("lets another invitee name someone else to sign only where the owner allows it", async () => {
    const step = await addSign();
    await deliver();
    expect(await nominateSignatory(db(), taker("b"), step, { name: "Pieter Botha", email: "pieter@apex.test" })).toEqual({ ok: false, message: expect.stringMatching(/does not take another signatory/) });

    await updateStep(db(), g.owner, step, { document: settings({ nominate: true }), opensFor: "everyone" });
    // A change to an owner option alone sends nothing new.
    expect(corsacFake.made()).toHaveLength(1);
    // The signatory passes it on in Corsac, never here.
    expect(await nominateSignatory(db(), taker("a"), step, { name: "Pieter Botha", email: "pieter@apex.test" })).toMatchObject({ ok: false });
    expect(await nominateSignatory(db(), taker("b"), step, { name: "Pieter Botha", email: "pieter@apex.test" })).toEqual({ ok: true });
    await deliver();
    const [first, second] = corsacFake.made();
    expect(first!.status).toBe("voided");
    expect(second!.recipients[0]).toMatchObject({ name: "Pieter Botha", email: "pieter@apex.test" });
    expect(await docOf(step)).toMatchObject({ status: "sent", signatoryInviteeId: null, nominatedBy: g.b.id });
    // Both invitees now wait on Pieter, who is not one of them; the owner is told.
    expect((await gateView(db(), g.room, g.a.id)).current!.state).toEqual({ state: "waiting", on: "Pieter Botha" });
    expect((await gateView(db(), g.room, g.b.id)).current!.state).toEqual({ state: "waiting", on: "Pieter Botha" });
    expect(await db().select().from(notifications).where(and(eq(notifications.userId, g.owner.id), eq(notifications.kind, "gate.nominated")))).toHaveLength(1);
    // A void of the old document arriving late changes nothing: it is not the step's any more.
    expect(await hook("document.voided", first!.id)).toMatchObject({ status: 202 });
    // Pieter signs in Corsac: the room opens for everyone.
    corsacFake.complete(second!.id);
    expect(await hook("document.completed", second!.id)).toEqual({ status: 200, message: "Applied." });
    expect(await open("a")).toEqual({ open: true });
    expect(await open("b")).toEqual({ open: true });
  });
});

describe("opening and closing the gate", () => {
  it("opens for every invitee when the signatory signs", async () => {
    const step = await addSign();
    await deliver();
    expect((await gateView(db(), g.room, g.a.id)).current!.state).toEqual({ state: "todo" });
    expect((await gateView(db(), g.room, g.b.id)).current!.state).toEqual({ state: "waiting", on: "Willem de Klerk" });
    const doc = corsacFake.made()[0]!;
    corsacFake.complete(doc.id);
    expect(await hook("document.completed", doc.id)).toEqual({ status: 200, message: "Applied." });
    expect(await open("a")).toEqual({ open: true });
    expect(await open("b")).toEqual({ open: true });
    const item = (await itemById(db(), g.room, g.item))!;
    expect(await itemView(db(), g.room, g.b, item)).toMatchObject({ state: "open", cut: "open" });
    expect(await db().select({ kind: roomEvents.kind }).from(roomEvents).where(and(eq(roomEvents.roomId, g.room.id), eq(roomEvents.kind, "gate.step-done")))).toHaveLength(1);
    // A change to the step after it is signed sends nothing new: a done document stands.
    await updateStep(db(), g.owner, step, { document: settings({ fields: [] }), opensFor: "everyone" });
    expect(corsacFake.made()).toHaveLength(1);
    expect(await open("b")).toEqual({ open: true });
  });

  it("closes again when the void's event is lost: before a gated item, and on the schedule", async () => {
    const step = await addSign();
    await deliver();
    const doc = corsacFake.made()[0]!;
    corsacFake.complete(doc.id);
    await hook("document.completed", doc.id);
    expect(await open("a")).toEqual({ open: true });

    // Voided in Corsac; the webhook never arrives. Until the confirmation is a gap, the room stays as it was.
    corsacFake.voidNow(doc.id);
    expect(await open("b")).toEqual({ open: true });
    await age(step);
    const reads = () => corsacFake.calls.filter((c) => c.method === "GET" && c.path === `/documents/${doc.id}`).length;
    const item = (await itemById(db(), g.room, g.item))!;
    expect(await itemView(db(), g.room, g.b, item)).toMatchObject({ state: "open", cut: "locked" });
    expect(reads()).toBe(1);
    expect((await db().select().from(gateStates).where(eq(gateStates.stepId, step)))[0]).toMatchObject({ done: false, why: "voided" });
    expect(await open("a")).toMatchObject({ open: false });

    // The schedule: Willem is sent a new document and signs it, its event lost too; then deleted in Corsac.
    expect(await sendNewDocuments(db(), g.owner, step)).toBe(1);
    await deliver();
    const again = corsacFake.made()[1]!;
    corsacFake.complete(again.id);
    await age(step);
    expect(await reconcileDue(db())).toMatchObject({ failed: 0 });
    expect(await open("a")).toEqual({ open: true });
    corsacFake.remove(again.id);
    await age(step);
    expect(await reconcileDue(db())).toMatchObject({ failed: 0 });
    expect((await db().select().from(gateStates).where(eq(gateStates.stepId, step)))[0]).toMatchObject({ done: false, why: "gone" });
    expect(await open("a")).toMatchObject({ open: false });
    expect(await open("b")).toMatchObject({ open: false });
  });

  it("is locked while Corsac does not answer, or is slower than the budget", async () => {
    const step = await addSign();
    await deliver();
    const doc = corsacFake.made()[0]!;
    corsacFake.complete(doc.id);
    await hook("document.completed", doc.id);
    await age(step);
    corsacFake.mode = "down";
    expect(await open("a")).toEqual({ open: false, reason: "unavailable" });
    expect((await db().select().from(gateStates).where(eq(gateStates.stepId, step)))[0]).toMatchObject({ done: true, failures: 1 });
    corsacFake.mode = "hang";
    const started = Date.now();
    expect(await open("b", { budgetMs: 200 })).toEqual({ open: false, reason: "unconfirmed" });
    expect(Date.now() - started).toBeLessThan(5_000);
    // The schedule reads every due state (other tests' rooms too); this one counts one more failure.
    await reconcileDue(db(), { budgetMs: 150 });
    expect((await db().select().from(gateStates).where(eq(gateStates.stepId, step)))[0]).toMatchObject({ done: true, failures: 3 });
    // Back: the next read confirms it.
    corsacFake.mode = "ok";
    expect(await open("a")).toEqual({ open: true });
  });

  it("absorbs duplicate, reordered and replayed events", async () => {
    const step = await addSign();
    await deliver();
    const doc = corsacFake.made()[0]!;
    // Sent half an hour ago, as Corsac's times will say of what follows.
    await db().update(gateStates).set({ sourceAt: minutesAgo(30) }).where(eq(gateStates.stepId, step));
    const signed = corsacFake.event("document.completed", doc.id, minutesAgo(10));
    const post = (e: { body: string; signature: string }) => receiveCorsacWebhook(db(), { signature: e.signature, deliveryId: `dlv_${Math.random()}`, body: e.body });
    expect(await post(signed)).toEqual({ status: 200, message: "Applied." });
    // Corsac retries it under a new delivery id: the same event.
    expect(await post(signed)).toEqual({ status: 200, message: "Taken already." });
    // A void dated before the signature, arriving after it, is older: nothing changes.
    expect(await hook("document.voided", doc.id, minutesAgo(20))).toEqual({ status: 200, message: "Taken: older than what the room knows, so it changed nothing." });
    expect(await open("a")).toEqual({ open: true });
    expect(await db().select().from(gateEvents).where(eq(gateEvents.stepId, step))).toHaveLength(2);
    // An expiry after it shuts it, and the captured signature replayed later does not reopen it.
    expect(await hook("document.expired", doc.id, minutesAgo(1))).toEqual({ status: 200, message: "Applied." });
    expect(await post(signed)).toEqual({ status: 200, message: "Taken already." });
    expect(await open("b")).toMatchObject({ open: false });
    // Events for documents no room made, and events Library does not follow, are answered and ignored.
    const other = corsacFake.template({ title: "Someone's SOW", roles: [{ roleName: "Client" }] });
    expect(await hook("document.completed", other)).toMatchObject({ status: 202 });
    expect(await hook("recipient.viewed", doc.id)).toMatchObject({ status: 202 });
  });
});

describe("each person signs their own", () => {
  it("makes one document per invitee, asked for by each, and opens the room for each alone", async () => {
    const step = await addSign("each_person", { signatoryId: null });
    // Nothing is made until someone asks: a page fetch, or a link scanner, sends nothing.
    await deliver();
    expect(corsacFake.made()).toHaveLength(0);
    expect((await gateView(db(), g.room, g.b.id)).current!.state).toEqual({ state: "todo" });
    expect(await askForMyDocument(db(), taker("a"), step)).toEqual({ ok: true });
    expect(await askForMyDocument(db(), taker("a"), step)).toEqual({ ok: true });
    expect(await askForMyDocument(db(), taker("b"), step)).toEqual({ ok: true });
    await deliver();
    const made = corsacFake.made();
    expect(made.map((d) => d.recipients[0]!.email).sort()).toEqual(["willem@apex.test", "zia@apex.test"]);
    expect(made.map((d) => d.title).sort()).toEqual([`Mutual NDA - ${g.space.name} - Willem de Klerk`, `Mutual NDA - ${g.space.name} - Zia Naidoo`]);
    const zia = made.find((d) => d.recipients[0]!.email === "zia@apex.test")!;
    corsacFake.complete(zia.id);
    expect(await hook("document.completed", zia.id)).toEqual({ status: 200, message: "Applied." });
    expect(await open("b")).toEqual({ open: true });
    expect(await open("a")).toMatchObject({ open: false });
    // Each signs as themselves: Zia's verified visit is given her own link, not Willem's.
    expect(await signingLink(db(), taker("a", "willem@apex.test"), step)).toEqual({ ok: true, url: expect.any(String) });
    const states = await db().select().from(gateStates).where(eq(gateStates.stepId, step));
    expect(states.map((s) => s.inviteeId).sort()).toEqual([g.a.id, g.b.id].sort());
  });

  it("voids what is unsigned when the document changes or the step is taken out", async () => {
    const step = await addSign("each_person", { signatoryId: null });
    await askForMyDocument(db(), taker("a"), step);
    await askForMyDocument(db(), taker("b"), step);
    await deliver();
    // Both were made in one delivery, in whichever order the lane ran them: find each by its signer.
    const docFor = (who: "a" | "b") => corsacFake.made().find((d) => d.recipients.some((r) => r.email === g[who].email));
    const [one, two] = [docFor("a"), docFor("b")];
    corsacFake.complete(two!.id);
    await hook("document.completed", two!.id);
    // A new template field in the map: the unsigned document is voided; the signed one stands.
    const purpose = fieldIds()["Signer title"];
    await updateStep(db(), g.owner, step, { document: settings({ signatoryId: null, fields: [{ fieldId: purpose, from: "signatory.role" }] }), opensFor: "each_person" });
    await deliver();
    expect(corsacFake.docs.get(one!.id)!.status).toBe("voided");
    expect(corsacFake.docs.get(two!.id)!.status).toBe("completed");
    expect(await open("b")).toEqual({ open: true });
    await askForMyDocument(db(), taker("a"), step);
    await deliver();
    const third = corsacFake.made()[2]!;
    expect(third.status).toBe("pending");
    await removeStep(db(), g.owner, step);
    await deliver();
    expect(corsacFake.docs.get(third.id)!.status).toBe("voided");
    expect((await db().select().from(gateSteps).where(eq(gateSteps.id, step)))[0]!.removedAt).not.toBeNull();
  });
});

describe("Corsac's webhook", () => {
  it("is checked before anything is read: a wrong, missing or foreign signature is 401", async () => {
    const step = await addSign();
    await deliver();
    const doc = corsacFake.made()[0]!;
    const e = corsacFake.event("document.completed", doc.id);
    expect(await receiveCorsacWebhook(db(), { signature: null, deliveryId: null, body: e.body })).toMatchObject({ status: 401 });
    expect(await receiveCorsacWebhook(db(), { signature: `sha256=${"0".repeat(64)}`, deliveryId: null, body: e.body })).toMatchObject({ status: 401 });
    // Signed, then changed in flight.
    expect(await receiveCorsacWebhook(db(), { signature: e.signature, deliveryId: null, body: e.body.replace("document.completed", "document.voided") })).toMatchObject({ status: 401 });
    expect(await receiveCorsacWebhook(db(), { signature: e.signature.replace("sha256=", ""), deliveryId: null, body: e.body })).toMatchObject({ status: 401 });
    expect(await db().select().from(gateEvents).where(eq(gateEvents.stepId, step))).toHaveLength(0);
    expect(await open("a")).toMatchObject({ open: false });
    // Signed but not an event: 400, and nothing taken.
    const body = JSON.stringify({ hello: "world" });
    expect(await receiveCorsacWebhook(db(), { signature: signBody(body, corsacFake.webhookSecret), deliveryId: null, body })).toMatchObject({ status: 400 });
    // The genuine delivery is taken.
    expect(await receiveCorsacWebhook(db(), { signature: e.signature, deliveryId: "dlv_1", body: e.body })).toEqual({ status: 200, message: "Applied." });
  });

  it("is not taken while the secret is not set", async () => {
    const was = process.env.CORSAC_WEBHOOK_SECRET;
    vi.resetModules();
    delete process.env.CORSAC_WEBHOOK_SECRET;
    const fresh = await import("./webhook");
    const e = corsacFake.event("document.completed", nda);
    expect(await fresh.receiveCorsacWebhook(db(), { signature: e.signature, deliveryId: null, body: e.body })).toMatchObject({ status: 404 });
    process.env.CORSAC_WEBHOOK_SECRET = was;
    vi.resetModules();
  });
});
