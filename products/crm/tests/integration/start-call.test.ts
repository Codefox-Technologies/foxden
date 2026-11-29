import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { newId } from "@/common/ids";

// CloudTalk is never called: the Make Call request is replaced by a recorder, so
// the test sees exactly which number would have rung.
const dialled: string[] = [];
vi.mock("@/modules/calls/cloudtalk", () => ({
  cloudtalkBasicAuth: () => "Basic test",
  findAgentIdByEmail: async () => null,
  makeCall: async ({ calleeNumber }: { calleeNumber: string }) => {
    dialled.push(calleeNumber);
    return { status: "ok" };
  },
}));

/**
 * start_call (Bastian): any of a contact's three numbers can be rung, by
 * field or by the number itself, and a number that is not on the record is
 * refused before anything is dialled.
 */
describe("start a call on a chosen number", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let startCall: typeof import("@/modules/calls/click-to-call").startCall;
  const actorUserId = newId("usr");
  const contactId = newId("cnt");
  const dncId = newId("cnt");

  beforeAll(async () => {
    process.env.CLOUDTALK_API_KEY_ID ??= "integration-key";
    process.env.CLOUDTALK_API_SECRET ??= "integration-secret";
    ({ db, sql } = await import("@/db/client"));
    const schema = await import("@/db/schema");
    ({ startCall } = await import("@/modules/calls/click-to-call"));
    await db.insert(schema.users).values({
      id: actorUserId,
      email: `${actorUserId}@test.local`,
      name: "Dial Rep",
      role: "member",
      cloudtalkAgentId: "42",
    });
    const numbers = { phone: "+27821234567", directPhone: "+27 11 555 0100", hqPhone: "+27115550000" };
    await db.insert(schema.contacts).values([
      { id: contactId, firstName: "Dial", lastName: "Target", ...numbers },
      { id: dncId, firstName: "Never", lastName: "Ring", ...numbers, doNotCall: true },
    ]);
  });

  afterAll(async () => {
    await sql.end({ timeout: 5 });
  });

  it("rings the line it is asked for and says which one rang", async () => {
    dialled.length = 0;
    expect(await startCall(db, { actorUserId, contactId })).toEqual({
      ok: true,
      dialled: { field: "phone", number: "+27821234567" },
    });
    expect(await startCall(db, { actorUserId, contactId, number: "+27115550100" })).toEqual({
      ok: true,
      dialled: { field: "directPhone", number: "+27115550100" },
    });
    expect(await startCall(db, { actorUserId, contactId, field: "hqPhone" })).toEqual({
      ok: true,
      dialled: { field: "hqPhone", number: "+27115550000" },
    });
    expect(dialled).toEqual(["+27821234567", "+27115550100", "+27115550000"]);
  });

  it("dials nothing for a number off the record, a disagreeing pair, or a Do-Not-Call contact", async () => {
    dialled.length = 0;
    expect(await startCall(db, { actorUserId, contactId, number: "+27119999999" })).toEqual({
      ok: false,
      reason: "number_not_on_record",
    });
    expect(await startCall(db, { actorUserId, contactId, field: "phone", number: "+27115550000" })).toEqual({
      ok: false,
      reason: "field_number_mismatch",
    });
    expect(await startCall(db, { actorUserId, contactId: dncId, number: "+27115550100" })).toEqual({
      ok: false,
      reason: "do_not_call",
    });
    expect(dialled).toEqual([]);
  });
});
