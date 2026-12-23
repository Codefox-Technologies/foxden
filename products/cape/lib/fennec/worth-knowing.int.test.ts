import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * What is worth knowing before talking to a caller, asked of Fennec's real door (its stand-in: the signature, the
 * sender and the shapes are the suite's own), in the name of the person on the phone and only for a call they may see.
 */
const SECRET = vi.hoisted(() => {
  const secret = "cape-fennec-pair-secret-0123456789abcdef";
  process.env.CAPE_FENNEC_SECRET = secret;
  process.env.FENNEC_ORIGIN = "https://crm.test.invalid";
  return secret;
});

const { db } = await import("@/lib/db/client");
const { env } = await import("@/lib/config/env");
const { answers } = await import("@codefox/shared/suite/door.ts");
const { contactByNumber, contactWorthKnowing } = await import("@codefox/shared/suite/fennec-messages.ts");
const { standInDoor } = await import("@codefox/shared/testing/suite-door.ts");
const { callFixture } = await import("@/lib/test/calls");
const { configureVoicemail } = await import("@/lib/engine/voicemail");
const { putLink } = await import("@/lib/fennec/settings");
const { callWorthKnowing } = await import("@/lib/fennec/lead");

const LINES = ["Waiting for their answer: quote 2, 12 400 GBP", "Still to do: Send the floor plan"];
const person = (contactId: string) => ({ contactId, name: "Ana Test", company: null, url: `https://crm.test.invalid/contacts/${contactId}`, ownerEmail: null, doNotCall: false,
  record: { kind: "lead" as const, id: "ld_1", label: "Lead", stage: "New", ownerName: null } });
let people: ReturnType<typeof person>[];
let asked: { reader: string; contactIds: string[] }[];
let down: boolean;
const lookup = answers(contactByNumber, () => ({ matches: people }));
const fennec = standInDoor("fennec", SECRET, [lookup, answers(contactWorthKnowing, ask => {
  asked.push(ask);
  return down ? new Response(null, { status: 502 }) : { records: [{ contactIds: ask.contactIds, lines: LINES }] };
})]);

let f: Awaited<ReturnType<typeof callFixture>>;
let manager: { id: string; role: string; email: string };
const opts = (fetchImpl = fennec) => ({ env: { ...env(), FENNEC_ORIGIN: "https://crm.test.invalid", CAPE_FENNEC_SECRET: SECRET }, fetchImpl });
const link = (enabled: boolean) => db.transaction(tx => putLink(tx, { tenantId: f.tenantId, clientId: "cli_calls", enabled, orgId: "org_codefox_ai", userId: manager.id }));

beforeEach(async () => {
  f = await callFixture();
  configureVoicemail("https://calls.test.invalid");
  manager = { id: await f.user("ada@example.com", "Ada"), role: "admin", email: "ada@example.com" };
  await link(true);
  people = [person("ct_ana")]; asked = []; down = false;
});

describe("worth knowing on a call", () => {
  it("is asked in the person's own name, and again each time", async () => {
    const id = (await f.customerCall("CA" + "1".repeat(32))).plan.interactionId;
    expect(await callWorthKnowing(f.tenantId, manager, id, opts())).toEqual({ know: LINES });
    await callWorthKnowing(f.tenantId, manager, id, opts());
    expect(asked).toEqual([{ reader: "ada@example.com", contactIds: ["ct_ana"] }, { reader: "ada@example.com", contactIds: ["ct_ana"] }]);
  });

  it("guesses between no two people on one number", async () => {
    people = [person("ct_ana"), person("ct_sam")];
    const id = (await f.customerCall("CA" + "1".repeat(32))).plan.interactionId;
    expect(await callWorthKnowing(f.tenantId, manager, id, opts())).toEqual({ know: [] });
    expect(asked).toEqual([]);
  });

  it("says nothing when Fennec is down, and with a Fennec too old to know the question", async () => {
    const id = (await f.customerCall("CA" + "1".repeat(32))).plan.interactionId;
    expect(await callWorthKnowing(f.tenantId, manager, id, opts(standInDoor("fennec", SECRET, [lookup])))).toEqual({ know: [] });
    down = true;
    expect(await callWorthKnowing(f.tenantId, manager, id, opts())).toEqual({ know: [] });
    expect(asked).toHaveLength(1);
  });

  it("asks nothing for a call the person may not see, or a client whose link is off", async () => {
    const call = await f.customerCall("CA" + "1".repeat(32));
    await f.callStatus(call.callSid);
    const stranger = { id: await f.user("sam@example.com", "Sam"), role: "agent", email: "sam@example.com" };
    expect(await callWorthKnowing(f.tenantId, stranger, call.plan.interactionId, opts())).toBe("not_found");
    await link(false);
    expect(await callWorthKnowing(f.tenantId, manager, call.plan.interactionId, opts())).toEqual({ know: [] });
    expect(asked).toEqual([]);
  });
});
