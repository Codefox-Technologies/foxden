/**
 * Moments (H11; docs/moments.md) against real Postgres, a fake Corsac generated from Corsac's committed OpenAPI
 * document (lib/test/corsac-fake.ts) and a stand-in Foxden Admin on a local port:
 *
 * - off by default: an event for a moment nobody switched on is answered and kept nowhere;
 * - switching one on asks Admin for exactly its event type, signed with the feed secret; an older Admin is said;
 * - a signed document a room sent is filed once, in the room's client space, as the brain's agent, and a replay acts
 *   once; one no room sent is "no place", with its reason, and nothing is filed;
 * - an event naming another organisation never acts in this one, and one naming none is nobody's while several exist;
 * - the agent's rights decide: a space it may not write in gets nothing;
 * - a handler that fails is tried again, then parked with a reason an admin reads;
 * - a document voided after it was filed is withdrawn, by the page's own record;
 * - the deal-stage moment changes nothing while the overview pages do not show a deal's stage (the rest of it is
 *   ./stage.int.test.ts).
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { SIGNATURE_HEADER, verifySignature } from "@codefox/shared/contracts/hmac.ts";
import { TIMESTAMP_HEADER } from "@codefox/shared/contracts/feed-client.ts";
import { subscriberDeliverySecret, suiteSubscriptionPayload } from "@codefox/shared/contracts/suite-event-subscribers.ts";
import { buildSuiteEvent, signEventDelivery, type SuiteEvent } from "@codefox/shared/contracts/suite-events.ts";
import { and, desc, eq, like, lt } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/suite/events/route";
import { getDb } from "@/lib/db/client";
import { brainDealMoves, brainMomentFilings, brainOrgSettings, brainRuns, corsacDocuments, gateStates, gateSteps, jobOutbox, organisations, pages, rooms, spaceMembers, spaces, spaceTypes, suiteEventInbox, untrustedSources, users, versions } from "@/lib/db/schema";
import { trashPage } from "@/lib/pages/write";
import { removeExpiredTrash } from "@/lib/write/trash";
import { newId } from "@/lib/ids";
import * as brainHandlers from "@/lib/outbox/handlers/brain";
import * as corsacHandlers from "@/lib/outbox/handlers/corsac";
import { createDeliveryLane } from "@/lib/outbox/worker";
import { addStep } from "@/lib/rooms/gate/manage";
import { fakeCorsac, type FakeCorsac } from "@/lib/test/corsac-fake";
import { seedGateWorld, type GateWorld } from "@/lib/test/gate";
import { seedPerson } from "@/lib/test/shell-factories";
import { receiveCorsacWebhook } from "@/lib/integrations/corsac/webhook";
import { setBrainIdentity } from "../identity";
import { beginRun, finishRun } from "../runs";
import { brainWords, setOrgBrain } from "../settings";
import { runMoment } from "./dispatch";
import { reconcileSigned, signedImportKey, sweepSigned, waitingWithdrawals, WITHDRAW_JOB, withdrawSigned } from "./signed";
import { momentViews } from "./status";
import { reaskAfterRefusal, SUBSCRIBE_JOB, sweepSubscription, tellAdmin } from "./subscribe";

const FEED = vi.hoisted(() => {
  const s = "library-feed-secret-for-moments-0123456789";
  process.env.CODEFOX_AUTH_FEED_SECRET = s;
  return s;
});

const db = () => getDb();
const allow = async () => ({ allow: true, wouldDeny: false, reason: null });
const deps = { decide: allow };
let corsacFake: FakeCorsac;
let admin: Server;
let adminMode: "ok" | "old" = "ok";
const asks: Array<{ types: string[]; verified: boolean }> = [];
let g: GateWorld;
let agent: { id: string };
let seq = 0;

beforeAll(async () => {
  corsacFake = await fakeCorsac();
  process.env.CORSAC_ORIGIN = corsacFake.origin;
  process.env.CORSAC_API_KEY = corsacFake.apiKey;
  process.env.CORSAC_WEBHOOK_SECRET = corsacFake.webhookSecret;
  // A stand-in for Admin's ask route: checks the signature as Admin does, answers what it was asked for.
  admin = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      if (adminMode === "old" || req.url !== "/api/events/subscription") return void res.writeHead(404).end("{}");
      const ts = String(req.headers[TIMESTAMP_HEADER]);
      const verified = verifySignature(suiteSubscriptionPayload(ts, "library", body), FEED, String(req.headers[SIGNATURE_HEADER]));
      const types = (JSON.parse(body) as { types: string[] }).types;
      asks.push({ types, verified });
      res.writeHead(verified ? 200 : 401, { "content-type": "application/json" }).end(JSON.stringify({ types, enabled: true }));
    });
  });
  await new Promise<void>((r) => admin.listen(0, "127.0.0.1", r));
  process.env.CODEFOX_AUTH_ORIGIN = `http://127.0.0.1:${(admin.address() as AddressInfo).port}`;
});
afterAll(async () => {
  admin.close();
  await corsacFake.close();
});
beforeEach(async () => {
  corsacFake.reset();
  corsacFake.mode = "ok";
  adminMode = "ok";
  asks.length = 0;
  await db().delete(jobOutbox).where(like(jobOutbox.kind, "library.deliver.%"));
  g = await seedGateWorld();
  // The brain's agent, named, a member who can edit the room's client space, whose type lets agents write.
  agent = await seedPerson(g.org, { kind: "agent", name: "The brain" });
  await db().insert(brainOrgSettings).values({ organisationId: g.org.id, identityUserId: agent.id });
  await db().insert(spaceMembers).values({ organisationId: g.org.id, spaceId: g.space.id, userId: agent.id, spaceRight: "edit" });
  const [sp] = await db().select({ typeId: spaces.typeId }).from(spaces).where(eq(spaces.id, g.space.id));
  await db().update(spaceTypes).set({ agents: "write" }).where(eq(spaceTypes.id, sp!.typeId!));
});
afterEach(() => {
  expect(corsacFake.violations).toEqual([]);
});

const ownerAdmin = () => ({ ...g.owner, role: "admin" as const });
const switchOn = async (moment: "corsac-signed" | "fennec-stage", on = true) => {
  await db().update(organisations).set({ brainOnByDefault: true }).where(eq(organisations.id, g.org.id));
  // The room's owner is a person; an admin of the organisation switches the brain.
  await db().execute(`UPDATE users SET role = 'admin' WHERE id = '${g.owner.id}'` as never);
  await setOrgBrain(db(), ownerAdmin(), "moments", { on: true, options: { [moment]: on } });
};

/** A room's NDA, made and sent through the fake, then signed by everyone: the Corsac document's id. */
async function signedRoomDocument(): Promise<string> {
  const nda = corsacFake.template({ title: "Mutual NDA", roles: [{ roleName: "Client" }, { roleName: "Countersigner", role: "signer" }] });
  const document = JSON.stringify({ templateId: nda, signatoryRole: "Client", signatoryId: g.a.id, others: [{ roleName: "Countersigner", name: "Sam Seller", email: "sam@example.test" }], fields: [], delegate: true, nominate: false });
  await addStep(db(), g.owner, g.room.id, "corsac-sign", { document, opensFor: "everyone" });
  const lane = createDeliveryLane(db(), { handlers: [{ jobs: corsacHandlers.jobs, periodic: [] }] });
  for (let i = 0; i < 5 && (await lane.tick("moments-tests")) > 0; i++);
  // The document this step just made: a room may hold several.
  const [row] = await db().select().from(corsacDocuments).where(and(eq(corsacDocuments.roomId, g.room.id), eq(corsacDocuments.status, "sent"))).orderBy(desc(corsacDocuments.createdAt)).limit(1);
  corsacFake.complete(row!.corsacDocumentId!);
  return row!.corsacDocumentId!;
}

const completed = (documentId: string, orgId: string | null = g.org.id): SuiteEvent =>
  buildSuiteEvent({ id: `soe_moment_${Date.now()}_${seq++}`, type: "corsac.document.completed", orgId, subject: { documentId }, data: { recipientCount: 2 } });

/** One delivery as Admin's router signs it for Library's own subscription. */
function deliver(event: SuiteEvent, secret = subscriberDeliverySecret(FEED)) {
  const rawBody = JSON.stringify(event);
  return POST(new Request("http://127.0.0.1/api/suite/events", { method: "POST", body: rawBody, headers: signEventDelivery({ rawBody, secret, event }) }));
}
const inbox = (eventId: string) => db().select().from(suiteEventInbox).where(eq(suiteEventInbox.eventId, eventId)).then((r) => r[0] ?? null);
const filedPage = (documentId: string, organisationId = g.org.id) => db().select().from(pages).where(and(eq(pages.organisationId, organisationId), eq(pages.importKey, signedImportKey(documentId)))).then((r) => r[0] ?? null);
const run = (e: SuiteEvent, lastAttempt = false) => runMoment(db(), e.product, e.id, { lastAttempt, deps });

describe("receiving", () => {
  it("refuses a delivery signed with anything but the derived key", async () => {
    const e = completed("doc_x");
    expect((await deliver(e, FEED)).status).toBe(401);
    expect((await deliver(e, "another-secret-of-at-least-32-characters")).status).toBe(401);
    expect(await inbox(e.id)).toBeNull();
  });

  it("is off by default: an event for a moment nobody switched on is answered and kept nowhere", async () => {
    // A fresh organisation (every part on by default) and an upgraded one alike.
    for (const onByDefault of [true, null]) {
      await db().update(organisations).set({ brainOnByDefault: onByDefault }).where(eq(organisations.id, g.org.id));
      const e = completed("doc_off");
      const res = await deliver(e);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ outcome: "ignored", why: "off" });
      expect(await inbox(e.id)).toBeNull();
    }
    expect(await db().select().from(jobOutbox).where(like(jobOutbox.kind, "library.deliver.brain.moment%"))).toHaveLength(0);
  });
});

describe("the subscription", () => {
  it("asks Admin for exactly the types switched on, signed with the feed secret, and says an older Admin", async () => {
    await switchOn("corsac-signed");
    expect(await db().select().from(jobOutbox).where(eq(jobOutbox.kind, SUBSCRIBE_JOB))).not.toHaveLength(0);
    expect(await tellAdmin(db())).toBe("subscribed");
    expect(asks.at(-1)).toMatchObject({ verified: true });
    expect(asks.at(-1)!.types).toContain("corsac.document.completed");
    const words = await brainWords(db(), g.org.id);
    expect((await momentViews(db(), g.org.id, words)).find((m) => m.id === "corsac-signed")).toMatchObject({ on: true });

    adminMode = "old";
    expect(await tellAdmin(db())).toBe("not_offered");
    const view = (await momentViews(db(), g.org.id, words)).find((m) => m.id === "corsac-signed")!;
    expect(view).toMatchObject({ waitingFor: "not-delivered" });
    expect(view.waitingWords).toMatch(/older than this Vulpes/);
  });
});

describe("a signed document", () => {
  it("is filed once, in the room's client space, as the brain's agent, noted with its day", async () => {
    await switchOn("corsac-signed");
    const documentId = await signedRoomDocument();
    const e = completed(documentId);
    expect(await (await deliver(e)).json()).toEqual({ outcome: "taken" });
    // The same delivery again (Admin's retry, a replay inside the window) acts once.
    expect(await (await deliver(e)).json()).toEqual({ outcome: "duplicate" });

    await run(e);
    expect(await inbox(e.id)).toMatchObject({ status: "done", result: "filed" });
    const page = (await filedPage(documentId))!;
    // Confidential (0059): no room can show one invitee's signed copy to another.
    expect(page).toMatchObject({ spaceId: g.space.id, kind: "file", confidential: true });
    const [v] = await db().select().from(versions).where(eq(versions.pageId, page.id));
    expect(v).toMatchObject({ authorIds: [agent.id], channel: "mcp" });
    expect(v!.note).toMatch(/^Signed in Corsac on \d{1,2} [A-Z][a-z]+ 20\d\d\./);
    expect(await db().select().from(untrustedSources).where(eq(untrustedSources.versionId, v!.id))).toHaveLength(1);
    // Its run is the session its write carries.
    const [r] = await db().select().from(brainRuns).where(and(eq(brainRuns.organisationId, g.org.id), eq(brainRuns.slot, `corsac-signed:${documentId}`)));
    expect(r).toMatchObject({ capability: "moments", status: "done", spaceId: g.space.id });
    expect(v!.mcpSessionId).toBe(r!.id);

    // A second event for the same document (a new id from Corsac's retry) files nothing twice.
    const again = completed(documentId);
    await deliver(again);
    await run(again);
    expect(await inbox(again.id)).toMatchObject({ status: "done", result: "filed-before" });
    expect(await db().select().from(pages).where(eq(pages.importKey, signedImportKey(documentId)))).toHaveLength(1);
  });

  it("files nothing for a document no room sent, and says why", async () => {
    await switchOn("corsac-signed");
    const e = completed("doc_made_elsewhere_in_corsac");
    await deliver(e);
    await run(e);
    expect(await inbox(e.id)).toMatchObject({ status: "no-place", result: "not-a-room-document" });
    expect(await filedPage("doc_made_elsewhere_in_corsac")).toBeNull();
    const view = (await momentViews(db(), g.org.id, await brainWords(db(), g.org.id))).find((m) => m.id === "corsac-signed")!;
    expect(view.last!.words).toMatch(/^No place: Corsac's event names only the document/);
  });

  it("never acts for another organisation, and an event naming none is nobody's while several exist", async () => {
    await switchOn("corsac-signed");
    const documentId = await signedRoomDocument();
    // Another organisation here, with the moment on, hears of this organisation's document: it is not its room's.
    const other = g;
    g = await seedGateWorld();
    await switchOn("corsac-signed");
    const e = completed(documentId, g.org.id);
    await deliver(e);
    await run(e);
    expect(await inbox(e.id)).toMatchObject({ organisationId: g.org.id, status: "no-place", result: "not-a-room-document" });
    expect(await filedPage(documentId, other.org.id)).toBeNull();
    expect(await filedPage(documentId, g.org.id)).toBeNull();
    // An organisation this Library does not hold, and none at all (Fennec's events name no tenant).
    expect(await (await deliver(completed(documentId, "org_nowhere.test"))).json()).toEqual({ outcome: "ignored", why: "unknown-org" });
    const stage = buildSuiteEvent({ id: `soe_stage_${seq++}_${Date.now()}`, type: "fennec.deal.stage_changed", orgId: null, subject: { dealId: "dl_1", pipelineId: "pl_1" }, data: { fromStageId: "st_1", toStageId: "st_2" } });
    expect(await (await deliver(stage)).json()).toEqual({ outcome: "ignored", why: "no-org" });
  });

  it("files nothing where the brain's agent may not write, and says what would let it", async () => {
    await switchOn("corsac-signed");
    const documentId = await signedRoomDocument();
    await db().delete(spaceMembers).where(and(eq(spaceMembers.spaceId, g.space.id), eq(spaceMembers.userId, agent.id)));
    const e = completed(documentId);
    await deliver(e);
    await run(e);
    expect(await inbox(e.id)).toMatchObject({ status: "no-place", result: "narrowed" });
    expect(await filedPage(documentId)).toBeNull();
  });

  it("is tried again when Corsac does not answer, then parked with a reason a manager reads", async () => {
    await switchOn("corsac-signed");
    const documentId = await signedRoomDocument();
    const e = completed(documentId);
    await deliver(e);
    corsacFake.mode = "down";
    await expect(run(e)).rejects.toThrow();
    expect(await inbox(e.id)).toMatchObject({ status: "queued", attempts: 1 });
    await run(e, true);
    const row = (await inbox(e.id))!;
    expect(row).toMatchObject({ status: "parked", result: "failed", attempts: 2 });
    expect(row.detail).toMatchObject({ reason: "Service unavailable" });
    expect(await filedPage(documentId)).toBeNull();
    // Switched off before its turn: nothing is done.
    corsacFake.mode = "ok";
    const later = completed(documentId);
    await deliver(later);
    await setOrgBrain(db(), ownerAdmin(), "moments", { options: { "corsac-signed": false } });
    await run(later);
    expect(await inbox(later.id)).toMatchObject({ status: "skipped", result: "switched-off" });
  });

  it("is withdrawn when the document is voided, found by the page's own record", async () => {
    await switchOn("corsac-signed");
    const documentId = await signedRoomDocument();
    const e = completed(documentId);
    await deliver(e);
    await run(e);
    expect((await filedPage(documentId))!.trashedAt).toBeNull();

    corsacFake.voidNow(documentId);
    const hook = corsacFake.event("document.voided", documentId, new Date(Date.now() + 1000));
    await receiveCorsacWebhook(db(), { signature: hook.signature, deliveryId: "dlv_1", body: hook.body });
    expect(await db().select().from(jobOutbox).where(eq(jobOutbox.kind, WITHDRAW_JOB))).toHaveLength(1);
    const lane = createDeliveryLane(db(), { handlers: [{ jobs: brainHandlers.jobs, periodic: [] }] });
    for (let i = 0; i < 5 && (await lane.tick("moments-tests")) > 0; i++);
    expect((await filedPage(documentId))!.trashedAt).not.toBeNull();
  });

  it("is withdrawn by the sweep when the gate's own reconciliation found it gone", async () => {
    await switchOn("corsac-signed");
    const documentId = await signedRoomDocument();
    const e = completed(documentId);
    await deliver(e);
    await run(e);
    const [doc] = await db().select().from(corsacDocuments).where(eq(corsacDocuments.corsacDocumentId, documentId));
    // What the gate's reconciliation writes when Corsac answers 404 for the document (lib/integrations/corsac/reconcile.ts).
    await db().delete(gateStates).where(eq(gateStates.stepId, doc!.stepId));
    await db().insert(gateStates).values({ id: newId("gss"), organisationId: g.org.id, roomId: g.room.id, stepId: doc!.stepId, inviteeId: null, done: false, why: "gone", sourceRef: documentId });
    expect(await sweepSigned(db())).toBeGreaterThanOrEqual(1);
    expect(await db().select().from(jobOutbox).where(and(eq(jobOutbox.kind, WITHDRAW_JOB), like(jobOutbox.idempotencyKey, `%${documentId}%`)))).toHaveLength(1);
  });
});

describe("the review's fixes (H11)", () => {
  const fileOne = async () => {
    await switchOn("corsac-signed");
    const documentId = await signedRoomDocument();
    const e = completed(documentId);
    await deliver(e);
    await run(e);
    expect((await filedPage(documentId))!.trashedAt).toBeNull();
    return documentId;
  };
  const withdrawRun = (documentId: string) => db().select().from(brainRuns).where(and(eq(brainRuns.organisationId, g.org.id), eq(brainRuns.slot, `corsac-signed:${documentId}:withdraw`))).then((r) => r[0] ?? null);

  it("withdraws a page the filing agent wrote after a manager names another agent", async () => {
    const documentId = await fileOne();
    const next = await seedPerson(g.org, { kind: "agent", name: "The next brain" });
    await db().insert(spaceMembers).values({ organisationId: g.org.id, spaceId: g.space.id, userId: next.id, spaceRight: "edit" });
    await setBrainIdentity(db(), ownerAdmin(), next.id);
    expect(await withdrawSigned(db(), g.org.id, documentId, "voided")).toBe("trashed");
    expect((await filedPage(documentId))!.trashedAt).not.toBeNull();
  });

  it("tries a withdrawal it cannot do yet again, says so on the Brain screen, and does it once it can", async () => {
    const documentId = await fileOne();
    // The agent can no longer edit the space: not a person's page, so it waits rather than ending.
    await db().delete(spaceMembers).where(and(eq(spaceMembers.spaceId, g.space.id), eq(spaceMembers.userId, agent.id)));
    await expect(withdrawSigned(db(), g.org.id, documentId, "voided")).rejects.toThrow(/can no longer edit there/);
    expect(await withdrawRun(documentId)).toMatchObject({ status: "failed", reason: "no-right" });
    const view = (await momentViews(db(), g.org.id, await brainWords(db(), g.org.id))).find((m) => m.id === "corsac-signed")!;
    expect(view.withdrawals).toEqual([{ reason: "no-right", count: 1, words: expect.stringContaining("A manager adds the agent back") }]);
    // No agent named, and the one that filed it switched off: it waits too, and says so.
    await db().delete(brainOrgSettings).where(eq(brainOrgSettings.organisationId, g.org.id));
    await db().update(users).set({ deactivatedAt: new Date() }).where(eq(users.id, agent.id));
    await expect(withdrawSigned(db(), g.org.id, documentId, "voided")).rejects.toThrow(/no agent/);
    // Put right, the same withdrawal is taken over and done.
    await db().update(users).set({ deactivatedAt: null }).where(eq(users.id, agent.id));
    await db().insert(brainOrgSettings).values({ organisationId: g.org.id, identityUserId: agent.id });
    await db().insert(spaceMembers).values({ organisationId: g.org.id, spaceId: g.space.id, userId: agent.id, spaceRight: "edit" });
    expect(await withdrawSigned(db(), g.org.id, documentId, "voided")).toBe("trashed");
    expect(await withdrawRun(documentId)).toMatchObject({ status: "done" });
  });

  it("queues a withdrawal again each hour after its job gave up, and never one that finished", async () => {
    const documentId = await fileOne();
    const [doc] = await db().select().from(corsacDocuments).where(eq(corsacDocuments.corsacDocumentId, documentId));
    await db().delete(gateStates).where(eq(gateStates.stepId, doc!.stepId));
    await db().insert(gateStates).values({ id: newId("gss"), organisationId: g.org.id, roomId: g.room.id, stepId: doc!.stepId, inviteeId: null, done: false, why: "voided", sourceRef: documentId, sourceAt: new Date() });
    // The sweep looks at every organisation here: count this document's jobs, not the sweep's total.
    const jobs = async () => (await db().select().from(jobOutbox).where(and(eq(jobOutbox.kind, WITHDRAW_JOB), like(jobOutbox.idempotencyKey, `%${documentId}:sweep:%`)))).length;
    const hour = new Date("2026-11-10T09:30:00Z");
    await sweepSigned(db(), hour);
    expect(await jobs()).toBe(1);
    // The same hour: queued already. The next: queued again, whatever became of the first.
    await sweepSigned(db(), hour);
    expect(await jobs()).toBe(1);
    await sweepSigned(db(), new Date("2026-11-10T10:30:00Z"));
    expect(await jobs()).toBe(2);
    // A person added a version: kept, finally, and the sweep stops looking at it.
    const pageId = (await filedPage(documentId))!.id;
    const [first] = await db().select().from(versions).where(eq(versions.pageId, pageId));
    await db().insert(versions).values({ id: newId("ver"), organisationId: g.org.id, pageId, number: 2, blobHash: first!.blobHash, fileName: "signed, with my note.pdf", authorIds: [g.owner.id], channel: "editor" });
    expect(await withdrawSigned(db(), g.org.id, documentId, "voided")).toBe("person-kept");
    await sweepSigned(db(), new Date("2026-11-10T11:30:00Z"));
    expect(await jobs()).toBe(2);
  });

  it("files nothing for a document whose room was deleted, whose step was removed, or that was superseded", async () => {
    await switchOn("corsac-signed");
    for (const undo of ["room", "step", "superseded"] as const) {
      g = await seedGateWorld();
      agent = await seedPerson(g.org, { kind: "agent", name: "The brain" });
      await db().insert(brainOrgSettings).values({ organisationId: g.org.id, identityUserId: agent.id });
      await db().insert(spaceMembers).values({ organisationId: g.org.id, spaceId: g.space.id, userId: agent.id, spaceRight: "edit" });
      await switchOn("corsac-signed");
      const documentId = await signedRoomDocument();
      const [doc] = await db().select().from(corsacDocuments).where(eq(corsacDocuments.corsacDocumentId, documentId));
      if (undo === "room") await db().update(rooms).set({ deletedAt: new Date(), deletedBy: g.owner.id }).where(eq(rooms.id, g.room.id));
      if (undo === "step") await db().update(gateSteps).set({ removedAt: new Date(), removedBy: g.owner.id }).where(eq(gateSteps.id, doc!.stepId));
      if (undo === "superseded") await db().update(corsacDocuments).set({ status: "superseded", supersededAt: new Date() }).where(eq(corsacDocuments.id, doc!.id));
      const e = completed(documentId);
      await deliver(e);
      await run(e);
      expect(await inbox(e.id), undo).toMatchObject({ status: "no-place", result: "not-a-room-document" });
      expect(await filedPage(documentId), undo).toBeNull();
    }
  });

  it("files a room's signed document whose event never came, once, from the gate's own record", async () => {
    await switchOn("corsac-signed");
    const documentId = await signedRoomDocument();
    // The gate knows it is signed (Corsac's webhook or its reconciliation); the suite event was lost.
    const hook = corsacFake.event("document.completed", documentId);
    await receiveCorsacWebhook(db(), { signature: hook.signature, deliveryId: "dlv_c", body: hook.body });
    expect(await reconcileSigned(db())).toBe(1);
    expect(await reconcileSigned(db())).toBe(0);
    const [kept] = await db().select().from(suiteEventInbox).where(and(eq(suiteEventInbox.organisationId, g.org.id), eq(suiteEventInbox.moment, "corsac-signed")));
    await runMoment(db(), "corsac", kept!.eventId, { lastAttempt: false, deps });
    expect(await inbox(kept!.eventId)).toMatchObject({ status: "done", result: "filed" });
    expect(await filedPage(documentId)).not.toBeNull();
    // An event arriving late for it files nothing twice.
    const late = completed(documentId);
    await deliver(late);
    await run(late);
    expect(await inbox(late.id)).toMatchObject({ result: "filed-before" });
  });

  it("asks Admin again after a refused signature, at most once in five minutes, and at a worker's start", async () => {
    await switchOn("corsac-signed");
    await db().delete(jobOutbox).where(eq(jobOutbox.kind, SUBSCRIBE_JOB));
    const at = new Date("2026-11-10T09:00:10Z");
    expect(await reaskAfterRefusal(db(), at)).toBe(true);
    expect(await reaskAfterRefusal(db(), new Date("2026-11-10T09:04:00Z"))).toBe(false);
    expect(await reaskAfterRefusal(db(), new Date("2026-11-10T09:05:10Z"))).toBe(true);
    // A forged delivery at the door queues the same ask.
    await db().delete(jobOutbox).where(eq(jobOutbox.kind, SUBSCRIBE_JOB));
    expect((await deliver(completed("doc_forged"), "a-forged-secret-of-at-least-32-characters")).status).toBe(401);
    expect(await db().select().from(jobOutbox).where(and(eq(jobOutbox.kind, SUBSCRIBE_JOB), like(jobOutbox.idempotencyKey, "%:refused:%")))).toHaveLength(1);
    // The sweep's key names this process, so the first sweep after a start asks even inside an hour another asked in.
    await db().delete(jobOutbox).where(eq(jobOutbox.kind, SUBSCRIBE_JOB));
    expect(await sweepSubscription(db())).toBe(true);
    const [job] = await db().select().from(jobOutbox).where(eq(jobOutbox.kind, SUBSCRIBE_JOB));
    expect(job!.idempotencyKey).toMatch(/:sweep:[0-9a-f]{12}:\d{4}-\d{2}-\d{2}T\d{2}$/);
  });

  it("handles an event parked for want of an agent again once a manager names one", async () => {
    const other = await seedPerson(g.org, { kind: "agent", name: "Another agent" });
    await switchOn("corsac-signed");
    const documentId = await signedRoomDocument();
    await db().delete(brainOrgSettings).where(eq(brainOrgSettings.organisationId, g.org.id));
    const e = completed(documentId);
    await deliver(e);
    await run(e, true);
    expect(await inbox(e.id)).toMatchObject({ status: "parked", result: "failed" });
    await db().insert(spaceMembers).values({ organisationId: g.org.id, spaceId: g.space.id, userId: other.id, spaceRight: "edit" });
    await setBrainIdentity(db(), ownerAdmin(), other.id);
    expect(await inbox(e.id)).toMatchObject({ status: "queued" });
    const [job] = await db().select().from(jobOutbox).where(and(eq(jobOutbox.kind, "library.deliver.brain.moment"), like(jobOutbox.idempotencyKey, `%${e.id}:again:%`)));
    expect(job).toBeDefined();
    await run(e);
    expect(await inbox(e.id)).toMatchObject({ status: "done", result: "filed" });
  });
});

describe("the second review's fixes (H11)", () => {
  /** A room document signed now, Corsac's webhook telling the gate so: what the catch-up reads. */
  const signedNow = async () => {
    const documentId = await signedRoomDocument();
    const hook = corsacFake.event("document.completed", documentId);
    await receiveCorsacWebhook(db(), { signature: hook.signature, deliveryId: `dlv_${seq++}`, body: hook.body });
    return documentId;
  };
  const keptFor = (documentId: string) => db().select().from(suiteEventInbox).where(and(eq(suiteEventInbox.organisationId, g.org.id), eq(suiteEventInbox.moment, "corsac-signed"))).then((rows) => rows.filter((r) => r.subject.documentId === documentId));
  const fileOne = async () => {
    await switchOn("corsac-signed");
    const documentId = await signedRoomDocument();
    const e = completed(documentId);
    await deliver(e);
    await run(e);
    expect(await inbox(e.id)).toMatchObject({ result: "filed" });
    return documentId;
  };
  const dropFilingRun = (documentId: string) => db().delete(brainRuns).where(and(eq(brainRuns.organisationId, g.org.id), eq(brainRuns.slot, `corsac-signed:${documentId}`)));

  it("switched on, files nothing signed before: not by the catch-up, not by a late event", async () => {
    const documentId = await signedNow();
    await switchOn("corsac-signed");
    await reconcileSigned(db());
    expect(await keptFor(documentId)).toEqual([]);
    const late = completed(documentId);
    await deliver(late);
    await run(late);
    expect(await inbox(late.id)).toMatchObject({ status: "skipped", result: "before-on" });
    expect(await filedPage(documentId)).toBeNull();
  });

  it("switched off and on again, never sweeps in what was signed while it was off", async () => {
    await switchOn("corsac-signed");
    await setOrgBrain(db(), ownerAdmin(), "moments", { options: { "corsac-signed": false } });
    const documentId = await signedNow();
    await new Promise((r) => setTimeout(r, 5));
    await setOrgBrain(db(), ownerAdmin(), "moments", { options: { "corsac-signed": true } });
    await reconcileSigned(db());
    expect(await keptFor(documentId)).toEqual([]);
    const late = completed(documentId);
    await deliver(late);
    await run(late);
    expect(await inbox(late.id)).toMatchObject({ status: "skipped", result: "before-on" });
  });

  it("looks back only the days an event can be lost in", async () => {
    await switchOn("corsac-signed");
    const documentId = await signedNow();
    const [doc] = await db().select().from(corsacDocuments).where(eq(corsacDocuments.corsacDocumentId, documentId));
    // As if read again nine days from now: past the window, never caught up.
    expect(await reconcileSigned(db(), 20, new Date(Date.now() + 9 * 86_400_000))).toBe(0);
    expect(await keptFor(documentId)).toEqual([]);
    expect(doc).toBeDefined();
  });

  it("never files again a copy a person removed, after the trash, the inbox row and the run are all gone", async () => {
    const documentId = await fileOne();
    const page = (await filedPage(documentId))!;
    await trashPage(db(), g.owner, page.id);
    await db().update(pages).set({ trashedAt: new Date(Date.now() - 400 * 86_400_000) }).where(eq(pages.id, page.id));
    expect((await removeExpiredTrash(db())).removed).toContain(page.id);
    await db().delete(suiteEventInbox).where(and(eq(suiteEventInbox.organisationId, g.org.id), eq(suiteEventInbox.moment, "corsac-signed")));
    await dropFilingRun(documentId);
    // The gate still knows it as signed, inside the window: the lasting record is what holds it back.
    const hook = corsacFake.event("document.completed", documentId);
    await receiveCorsacWebhook(db(), { signature: hook.signature, deliveryId: "dlv_again", body: hook.body });
    await reconcileSigned(db());
    expect(await keptFor(documentId)).toEqual([]);
    const late = completed(documentId);
    await deliver(late);
    await run(late);
    expect(await inbox(late.id)).toMatchObject({ result: "filed-before" });
    expect(await filedPage(documentId)).toBeNull();
  });

  it("keeps a page another agent added to, even once the filing run has left the log", async () => {
    const documentId = await fileOne();
    await dropFilingRun(documentId);
    const helper = await seedPerson(g.org, { kind: "agent", name: "A person's own agent" });
    const pageId = (await filedPage(documentId))!.id;
    const [first] = await db().select().from(versions).where(eq(versions.pageId, pageId));
    await db().insert(versions).values({ id: newId("ver"), organisationId: g.org.id, pageId, number: 2, blobHash: first!.blobHash, fileName: "annotated.pdf", authorIds: [helper.id], channel: "mcp" });
    expect(await withdrawSigned(db(), g.org.id, documentId, "voided")).toBe("person-kept");
    expect((await filedPage(documentId))!.trashedAt).toBeNull();
  });

  it("shows a withdrawal stuck for want of any agent, and ends it when a person trashes the page", async () => {
    const documentId = await fileOne();
    await dropFilingRun(documentId);
    await db().delete(brainOrgSettings).where(eq(brainOrgSettings.organisationId, g.org.id));
    await db().update(users).set({ deactivatedAt: new Date() }).where(eq(users.id, agent.id));
    await expect(withdrawSigned(db(), g.org.id, documentId, "voided")).rejects.toThrow(/no agent/);
    expect(await waitingWithdrawals(db(), g.org.id)).toEqual([{ reason: "no-agent", count: 1 }]);
    await trashPage(db(), g.owner, (await filedPage(documentId))!.id);
    expect(await withdrawSigned(db(), g.org.id, documentId, "voided")).toBe("none");
    expect(await waitingWithdrawals(db(), g.org.id)).toEqual([]);
    expect((await db().select().from(brainMomentFilings).where(eq(brainMomentFilings.documentId, documentId)))).toHaveLength(1);
  });

  it("closes, from the sweep alone, a waiting withdrawal whose page a person trashed or that is gone for good", async () => {
    const trashed = await fileOne();
    const gone = await fileOne();
    for (const documentId of [trashed, gone]) {
      const r = await beginRun(db(), { organisationId: g.org.id, capability: "moments", slot: `corsac-signed:${documentId}:withdraw`, actorId: agent.id, cap: 10 });
      await finishRun(db(), r!, "failed", "no-right");
    }
    expect(await waitingWithdrawals(db(), g.org.id)).toEqual([{ reason: "no-right", count: 2 }]);
    // A person trashes one copy; the other's page goes for good. No job is queued for either, and none runs.
    await trashPage(db(), g.owner, (await filedPage(trashed))!.id);
    const page = (await filedPage(gone))!;
    await trashPage(db(), g.owner, page.id);
    await db().update(pages).set({ trashedAt: new Date(Date.now() - 400 * 86_400_000) }).where(eq(pages.id, page.id));
    expect((await removeExpiredTrash(db())).removed).toContain(page.id);
    await db().delete(jobOutbox).where(eq(jobOutbox.kind, WITHDRAW_JOB));
    await sweepSigned(db());
    expect(await waitingWithdrawals(db(), g.org.id)).toEqual([]);
    for (const documentId of [trashed, gone]) {
      const [r] = await db().select().from(brainRuns).where(and(eq(brainRuns.organisationId, g.org.id), eq(brainRuns.slot, `corsac-signed:${documentId}:withdraw`)));
      expect(r, documentId).toMatchObject({ status: "done", reason: "already-gone" });
    }
    const view = (await momentViews(db(), g.org.id, await brainWords(db(), g.org.id))).find((m) => m.id === "corsac-signed")!;
    expect(view.withdrawals).toEqual([]);
  });

  it("queues a new withdrawal before one still waiting, whatever their age", async () => {
    // The sweep reads every organisation here: ancient states an earlier run of this test left would sort first.
    const ANCIENT = new Date("2000-01-01");
    await db().delete(gateStates).where(lt(gateStates.sourceAt, ANCIENT));
    await switchOn("corsac-signed");
    const docs: string[] = [];
    for (let i = 0; i < 2; i++) {
      const documentId = await signedRoomDocument();
      const e = completed(documentId);
      await deliver(e);
      await run(e);
      docs.push(documentId);
    }
    const [stuck, fresh] = docs as [string, string];
    expect(stuck).not.toBe(fresh);
    for (const [documentId, at] of [[stuck, "1980-01-01"], [fresh, "1990-01-01"]] as const) {
      const [doc] = await db().select().from(corsacDocuments).where(eq(corsacDocuments.corsacDocumentId, documentId));
      await db().delete(gateStates).where(eq(gateStates.stepId, doc!.stepId));
      await db().insert(gateStates).values({ id: newId("gss"), organisationId: g.org.id, roomId: g.room.id, stepId: doc!.stepId, inviteeId: null, done: false, why: "voided", sourceRef: documentId, sourceAt: new Date(at) });
    }
    // The older one is stuck: its withdrawal ran and waits.
    const r = await beginRun(db(), { organisationId: g.org.id, capability: "moments", slot: `corsac-signed:${stuck}:withdraw`, actorId: agent.id, cap: 10 });
    await finishRun(db(), r!, "failed", "no-right");
    await sweepSigned(db(), new Date("2026-11-10T12:30:00Z"), 1);
    const queued = (await db().select().from(jobOutbox).where(and(eq(jobOutbox.kind, WITHDRAW_JOB), like(jobOutbox.idempotencyKey, "%:sweep:2026-11-10T12")))).map((j) => j.idempotencyKey);
    await db().delete(gateStates).where(lt(gateStates.sourceAt, ANCIENT));
    expect(queued.some((k) => !!k?.includes(fresh))).toBe(true);
    expect(queued.some((k) => !!k?.includes(stuck))).toBe(false);
  });
});

describe("a deal changing stage", () => {
  it("changes nothing while the overview pages do not show a deal's stage, and says so (H12)", async () => {
    await switchOn("fennec-stage");
    const pagesBefore = (await db().select({ id: pages.id }).from(pages).where(eq(pages.organisationId, g.org.id))).length;
    const eventId = `soe_stage_${Date.now()}_${seq++}`;
    await db().insert(suiteEventInbox).values({ product: "fennec", eventId, organisationId: g.org.id, moment: "fennec-stage", type: "fennec.deal.stage_changed", occurredAt: new Date(), subject: { dealId: "dl_1", pipelineId: "pl_1" }, data: { fromStageId: "st_1", toStageId: "st_2" } });
    await runMoment(db(), "fennec", eventId, { lastAttempt: false });
    expect(await inbox(eventId)).toMatchObject({ status: "skipped", result: "stage-hidden", detail: { dealId: "dl_1", toStageId: "st_2" } });
    expect(await db().select().from(brainDealMoves).where(eq(brainDealMoves.organisationId, g.org.id))).toEqual([]);
    expect((await db().select({ id: pages.id }).from(pages).where(eq(pages.organisationId, g.org.id))).length).toBe(pagesBefore);
  });
});
