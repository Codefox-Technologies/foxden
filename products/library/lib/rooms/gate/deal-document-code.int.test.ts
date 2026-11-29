/**
 * The deal's own document, as its signatory takes it (steps/deal-document.ts): Fennec hands the signing link only to
 * an address a code proved in this room, and a room whose NDA is the deal's own had no way to prove one (soft-launch
 * test: "Your address has not been checked in this room yet", with nothing to check it with). The step
 * now sends the signatory a code itself, and the address it proves is what reaches Fennec.
 */
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/lib/db/client";
import { fennecGateDocuments, rooms } from "@/lib/db/schema";
import { codeIn, mailbox, seedGateWorld, type GateWorld, type Mailbox } from "@/lib/test/gate";
import { gateView } from "./engine";
import { addStep } from "./manage";
import { signingLink } from "./steps/deal-document";
import { checkDealDocumentCode, provedAddress, requestDealDocumentCode, takeable, type Taker } from "./visit";

vi.hoisted(() => {
  process.env.RESEND_API_KEY = "re_test_not_a_key";
  process.env.LIBRARY_EMAIL_FROM = "Library <library@example.test>";
  process.env.FENNEC_ORIGIN = "https://crm.example.test";
  process.env.LIBRARY_FENNEC_SECRET = "library-fennec-test-secret-0123456789abcdef";
});

const fennec = vi.hoisted(() => ({ asked: [] as Array<{ email: string; verified: boolean }> }));
vi.mock("@/lib/integrations/fennec/lookup", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  readDealDocument: async () => ({
    ok: true,
    answer: {
      found: true,
      document: { kind: { label: "NDA" }, signedStep: "nda_signed", milestoneListed: false, signatory: { name: "Willem de Klerk", email: "willem@apex.test" }, paper: { status: "sent" }, signed: false, how: null, ref: "ref_1" },
    },
  }),
  askSigningLink: async (input: { outsider: { email: string; verified: boolean } }) => {
    fennec.asked.push(input.outsider);
    return input.outsider.verified ? { allow: true, url: "https://sign.example.test/s/abc" } : { deny: true, reason: "unverified" };
  },
}));

const db = () => getDb();
let box: Mailbox;
let g: GateWorld;
let stepId: string;
beforeAll(async () => {
  box = await mailbox();
});
afterAll(() => box.close());
beforeEach(async () => {
  g = await seedGateWorld();
  fennec.asked = [];
  await db().update(rooms).set({ fennecDealId: "dl_apex" }).where(eq(rooms.id, g.room.id));
  g.room = { ...g.room, fennecDealId: "dl_apex" };
  stepId = await addStep(db(), g.owner, g.room.id, "deal-document", { kind: "nda", opensFor: "everyone" });
  await db().insert(fennecGateDocuments).values({
    organisationId: g.room.organisationId,
    stepId,
    roomId: g.room.id,
    dealId: "dl_apex",
    kind: "nda",
    kindLabel: "NDA",
    signedStep: "nda_signed",
    milestoneListed: false,
    signatoryName: "Willem de Klerk",
    signatoryEmail: "willem@apex.test",
    paperStatus: "sent",
  });
});

const taker = (who: "a" | "b", visit: Taker["visit"] = null): Taker => ({ room: g.room, invitee: g[who], visit });

describe("the deal's own document, its signatory's code", () => {
  it("the signatory proves their address on the step, and Fennec is then asked with it proved", async () => {
    expect((await gateView(db(), g.room, g.a.id)).current?.state).toEqual({ state: "todo" });
    const at = (await takeable(db(), taker("a"), stepId, "deal-document"))!;
    expect(await signingLink(g.room, at.step, g.a, await provedAddress(db(), taker("a")))).toMatchObject({ ok: false, message: expect.stringContaining("not been checked") });

    expect(await requestDealDocumentCode(db(), taker("a"), stepId)).toMatchObject({ ok: true, email: "willem@apex.test" });
    await box.deliver();
    const checked = await checkDealDocumentCode(db(), taker("a"), stepId, codeIn(box.last("willem@apex.test")!.text)!);
    expect(checked).toMatchObject({ ok: true, email: "willem@apex.test" });

    // The action keeps the proved address on the visit (`passStepIn`), which is where the step reads it.
    const visit = { email: "willem@apex.test" } as Taker["visit"];
    expect(await signingLink(g.room, at.step, g.a, await provedAddress(db(), taker("a", visit)))).toEqual({ ok: true, url: "https://sign.example.test/s/abc" });
    expect(fennec.asked).toEqual([{ email: "willem@apex.test", verified: false }, { email: "willem@apex.test", verified: true }]);
  });

  it("a first view, before Library has read the deal once, reads it: the signatory signs, never waits on someone else", async () => {
    await db().delete(fennecGateDocuments).where(eq(fennecGateDocuments.stepId, stepId));
    // Without a read (an owner's screen) it is not confirmed yet, not waiting on nobody.
    expect((await gateView(db(), g.room, g.a.id)).current?.state).toEqual({ state: "locked", why: "unconfirmed" });
    expect((await gateView(db(), g.room, g.a.id, { reconcile: true })).current?.state).toEqual({ state: "todo" });
    expect((await gateView(db(), g.room, g.b.id)).current?.state).toEqual({ state: "waiting", on: "Willem de Klerk" });
  });

  it("nobody else is sent a code: the step is not theirs to take", async () => {
    expect((await gateView(db(), g.room, g.b.id)).current?.state).toMatchObject({ state: "waiting" });
    expect(await requestDealDocumentCode(db(), taker("b"), stepId)).toMatchObject({ ok: false });
    expect(await checkDealDocumentCode(db(), taker("b"), stepId, "000000")).toMatchObject({ ok: false });
  });
});
