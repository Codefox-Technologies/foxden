import { expect, it, vi } from "vitest";
import { answers, refuse } from "@codefox/shared/suite/door.ts";
import { askerOf, standInDoor } from "@codefox/shared/testing/suite-door.ts";

/** What the other apps send Library, through its one door and a real database. */
vi.hoisted(() => {
  process.env.LIBRARY_ARCTIC_SECRET = "library-arctic-pair-secret-0123456789abcdef";
  process.env.LIBRARY_FENNEC_SECRET = "library-fennec-pair-secret-0123456789abcdef";
  process.env.FENNEC_ORIGIN = "https://crm.test.invalid";
  process.env.LIBRARY_CORSAC_SECRET = "library-corsac-pair-secret-0123456789abcdef";
  process.env.CORSAC_ORIGIN = "https://sign.test.invalid";
  process.env.RECALL_ORIGIN = "https://meet.test.invalid";
  process.env.LIBRARY_CAPE_SECRET = "library-cape-pair-secret-0123456789abcdef";
  process.env.CAPE_ORIGIN = "https://calls.test.invalid";
});
const { callRead, clientFile, deliveryDecide, documentFile, meetingFile, meetingsWanted } = await import("@codefox/shared/suite/app-messages.ts");
const { POST } = await import("@/app/api/suite/call/route");
const ask = askerOf(POST, "library", { recall: "library-arctic-pair-secret-0123456789abcdef", fennec: "library-fennec-pair-secret-0123456789abcdef", corsac: "library-corsac-pair-secret-0123456789abcdef" });
const deleted = { v: 2, type: "meeting.deleted", source: "recall", id: "mtg_1", orgId: "org_none_test", emittedAt: new Date().toISOString() };

it("reads each app's message by its own contract, and files nothing for an organisation it does not have", async () => {
  expect(await ask("recall", meetingFile, deleted)).toMatchObject({ ok: false, status: 403, error: "unknown_org" });
  expect(await ask("recall", meetingFile, { type: "meeting.deleted" })).toMatchObject({ ok: false, status: 400, error: "invalid_body" });
  expect(await ask("fennec", clientFile, { type: "nothing" })).toMatchObject({ ok: false, status: 400, error: "invalid_body" });
  expect(await ask("corsac", documentFile, { source: "corsac" })).toMatchObject({ ok: false, status: 400, error: "invalid_body" });
});

it("takes a whole transcript, and nothing far past one", async () => {
  expect(await ask("recall", meetingFile, { ...deleted, transcript: "x".repeat(1_500_000) })).toMatchObject({ status: 403 });
  expect(await ask("recall", meetingFile, { ...deleted, transcript: "x".repeat(2_100_000) })).toMatchObject({ status: 413, error: "too_large" });
});

it("lets an app file only as itself", async () => {
  expect(await ask("fennec", documentFile, { source: "corsac" })).toMatchObject({ ok: false, status: 400, error: "invalid_body" });
  expect(await ask("corsac", clientFile, {})).toMatchObject({ ok: false, status: 403, error: "not_allowed" });
  expect(await ask("fennec", meetingFile, deleted)).toMatchObject({ ok: false, status: 403, error: "not_allowed" });
});

it("asks Cape for a call, Arctic for meetings and Corsac for a document", async () => {
  const { readCapeCall } = await import("@/lib/brain/listen/cape");
  const { askArcticLoad } = await import("@/lib/brain/listen/arctic");
  const { askSignedDocumentView } = await import("@/lib/integrations/corsac/door");
  const { getDb } = await import("@/lib/db/client");
  const cape = standInDoor("cape", process.env.LIBRARY_CAPE_SECRET!, [answers(callRead, ({ callId }) => (callId === "none" ? { found: false } : refuse("unknown_org", 403)))]);
  expect(await readCapeCall("org_example_test", "none", { fetchImpl: cape })).toEqual({ ok: true, answer: { found: false }, origin: "https://calls.test.invalid" });
  expect(await readCapeCall("org_example_test", "int_1", { fetchImpl: cape })).toEqual({ ok: false, why: "refused" });
  const arctic = standInDoor("recall", process.env.LIBRARY_ARCTIC_SECRET!, [answers(meetingsWanted, () => ({ calls: "nonsense" }))]);
  const page = { since: null, after: null, limit: 10, dryRun: true };
  expect(await askArcticLoad(getDb(), "org_none_test", page, { fetchImpl: arctic })).toMatchObject({ ok: false, why: "unreadable" });
  const want = { organisationId: "org_example_test", documentId: "doc_1", sha256: "a".repeat(64), outsider: { email: "ann@example.test", verified: true }, room: { id: "room_1", name: "Lease" } };
  vi.stubGlobal("fetch", standInDoor("corsac", process.env.LIBRARY_CORSAC_SECRET!, [answers(deliveryDecide, () => ({ deny: true, reason: "not_recipient" }))]));
  expect(await askSignedDocumentView(want)).toEqual({ deny: true, reason: "not_recipient" });
  vi.stubGlobal("fetch", standInDoor("corsac", "", []));
  expect(await askSignedDocumentView(want)).toEqual({ deny: true, reason: "not_configured" });
  vi.unstubAllGlobals();
});

it("tells Fennec what happened in a room, and tries again when Fennec does not take it", async () => {
  const { roomTell } = await import("@codefox/shared/suite/fennec-messages.ts");
  const { postToFennec } = await import("@/lib/outbox/handlers/fennec");
  const at = new Date().toISOString();
  const event = {
    v: 1 as const, source: "library" as const, orgId: "org_example_test", id: "rq_1", emittedAt: at, type: "library.room.question" as const,
    room: { id: "room_1", name: "Lease", preparedFor: null, dealId: null }, invitee: { id: "inv_1", name: "Ann", email: "ann@example.test", fennecContactId: null },
    question: { id: "q_1", ref: "Q1", body: "When?", on: "The deck", askedAt: at },
  };
  const told: unknown[] = [];
  await postToFennec(event, standInDoor("fennec", process.env.LIBRARY_FENNEC_SECRET!, [answers(roomTell, (said) => (told.push(said), { accepted: true as const, replay: false }))]));
  expect(told).toEqual([event]);
  await expect(postToFennec(event, standInDoor("fennec", process.env.LIBRARY_FENNEC_SECRET!, [answers(roomTell, () => refuse("unknown_org", 403))]))).rejects.toThrow("403 (unknown_org)");
});
