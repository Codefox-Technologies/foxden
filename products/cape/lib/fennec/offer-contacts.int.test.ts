import { answers, refuse } from "@codefox/shared/suite/door.ts";
import { contactsAdd } from "@codefox/shared/suite/fennec-messages.ts";
import { standInDoor } from "@codefox/shared/testing/suite-door.ts";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Cape's saved people, offered to Fennec, against a stand-in for Fennec's suite door. What crosses is the name, company, email and live numbers of the linked client's people, never
 * the notes; a second press sends nobody again; an archived contact is never offered; and while a client is linked
 * Cape saves no new contact for it.
 */
const SECRET = vi.hoisted(() => {
  const secret = "cape-fennec-pair-secret-0123456789abcdef";
  process.env.CAPE_FENNEC_SECRET = secret;
  process.env.FENNEC_ORIGIN = "http://127.0.0.1:9";
  return secret;
});

const { sql, db } = await import("@/lib/db/client");
const { env } = await import("@/lib/config/env");
const { callFixture } = await import("@/lib/test/calls");
const { putLink } = await import("@/lib/fennec/settings");
const { archiveContact, createContact } = await import("@/lib/contacts/contacts");
const { callsReachFennec, offerSavedPeople, savedPeopleToOffer } = await import("@/lib/fennec/offer-contacts");

const fake = { origin: "https://crm.test.invalid", asked: [] as { staffEmail: string; people: { ref: string; numbers: string[] }[] }[], raw: [] as string[], has: new Set<string>(), down: false };
beforeAll(() => {
  vi.stubGlobal("fetch", standInDoor("fennec", SECRET, [answers(contactsAdd, ask => {
    if (fake.down) return refuse("down", 503);
    fake.asked.push(ask); fake.raw.push(JSON.stringify(ask));
    return { results: ask.people.map(p => {
      const known = p.numbers.some(n => fake.has.has(n));
      for (const n of p.numbers) fake.has.add(n);
      return { ref: p.ref, contactId: `cnt_${p.numbers[0].slice(-6)}`, created: !known };
    }) };
  })]));
});
afterAll(() => vi.unstubAllGlobals());

const META = { ip: null, userAgent: null };
let f: Awaited<ReturnType<typeof callFixture>>;
let manager: { userId: string; email: string; meta: typeof META };
const e = () => ({ ...env(), FENNEC_ORIGIN: fake.origin, CAPE_FENNEC_SECRET: SECRET });
const link = (enabled: boolean) => db.transaction(tx => putLink(tx, { tenantId: f.tenantId, clientId: "cli_calls", enabled, orgId: "org_codefox_ai", userId: manager.userId }));
const save = (name: string, number: string, notes?: string) => createContact(f.tenantId, manager, { name, numbers: [{ number, label: "Mobile" }], notes } as never);

beforeEach(async () => {
  f = await callFixture();
  manager = { userId: await f.user("ada@example.com", "Ada"), email: "ada@example.com", meta: META };
  fake.asked = []; fake.raw = []; fake.has.clear(); fake.down = false;
});

describe("Saved people, offered to Fennec", () => {
  it("offers nobody until a client is linked, then the live ones once, without their notes", async () => {
    const thandi = await save("Thandi Nkosi", "+27820000011", "Prefers mornings. Private note.");
    const gone = await save("Gone Away", "+27820000012");
    await save("Known There", "+27820000013");
    expect(thandi.ok && gone.ok).toBe(true);
    if (gone.ok) await archiveContact(f.tenantId, manager, gone.id);
    fake.has.add("+27820000013");

    expect(await savedPeopleToOffer(f.tenantId, e())).toBe(0);
    expect(await offerSavedPeople(f.tenantId, manager, { env: e() })).toMatchObject({ ok: true, added: 0, known: 0, left: 0 });
    expect(fake.asked).toEqual([]);

    await link(true);
    expect(await savedPeopleToOffer(f.tenantId, e())).toBe(2);
    expect(await offerSavedPeople(f.tenantId, manager, { env: e() })).toEqual({ ok: true, added: 1, known: 1, left: 0 });
    expect(fake.asked).toHaveLength(1);
    expect(fake.asked[0]).toMatchObject({ staffEmail: "ada@example.com" });
    expect(fake.asked[0].people.map(p => p.numbers)).toEqual([["+27820000011"], ["+27820000013"]]);
    expect(fake.raw.join()).not.toContain("Private note");
    expect(fake.raw.join()).not.toContain("Gone Away");

    // A second press, and two at once, send nobody again; Cape's own rows are still there.
    await Promise.all([offerSavedPeople(f.tenantId, manager, { env: e() }), offerSavedPeople(f.tenantId, manager, { env: e() })]);
    expect(fake.asked).toHaveLength(1);
    const rows = await sql`SELECT name, notes, fennec_contact_id FROM contacts WHERE archived_at IS NULL ORDER BY name`;
    expect(rows.map(r => r.name)).toEqual(["Known There", "Thandi Nkosi"]);
    expect(rows.every(r => r.fennec_contact_id)).toBe(true);
    expect(rows[1].notes).toBe("Prefers mornings. Private note.");
  });

  it("tells Admin a step is left until the calls are sent and the people offered, and takes a no for an answer", async () => {
    expect(await callsReachFennec({ ...e(), CAPE_FENNEC_SECRET: undefined })).toBeNull();
    await save("Thandi Nkosi", "+27820000011");
    expect(await callsReachFennec(e())).toBe(false);
    await link(true);
    expect(await callsReachFennec(e())).toBe(false);
    await offerSavedPeople(f.tenantId, manager, { env: e() });
    expect(await callsReachFennec(e())).toBe(true);
    // Another account: undecided it is a step, switched off on purpose it is not.
    await sql`INSERT INTO clients (id, tenant_id, name) VALUES ('cli_second', ${f.tenantId}, 'Second')`;
    expect(await callsReachFennec(e())).toBe(false);
    await db.transaction(tx => putLink(tx, { tenantId: f.tenantId, clientId: "cli_second", enabled: false, orgId: "org_codefox_ai", userId: manager.userId }));
    expect(await callsReachFennec(e())).toBe(true);
    await link(false);
    expect(await callsReachFennec(e())).toBe(false);
  });

  it("marks nobody offered when Fennec does not take them, and says so", async () => {
    await save("Thandi Nkosi", "+27820000011");
    await link(true);
    fake.down = true;
    expect(await offerSavedPeople(f.tenantId, manager, { env: e() })).toMatchObject({ ok: false, status: 502, added: 0 });
    expect(await savedPeopleToOffer(f.tenantId, e())).toBe(1);
  });

  it("saves no new contact for a client whose people are Fennec's", async () => {
    await link(true);
    expect(await save("New Person", "+27820000014")).toMatchObject({ ok: false, status: 409, code: "in_fennec" });
    await link(false);
    expect(await save("New Person", "+27820000014")).toMatchObject({ ok: true });
  });
});
