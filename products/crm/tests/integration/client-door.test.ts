import { answers, refuse } from "@codefox/shared/suite/door.ts";
import { doorLetIn, doorRead, doorShutOut, type DoorLetIn, type DoorShutOut } from "@codefox/shared/suite/client-door-messages.ts";
import { standInDoor } from "@codefox/shared/testing/suite-door.ts";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { newId } from "@/common/ids";

/**
 * Letting a client's person in at the client door, from the client's page. The attacks: a colleague who does not run
 * the client pressing it, and a person who is not at the client named in the press. Library is stood in for by its real door.
 */
const SECRET = "library-fennec-integration-secret-0123456789abcdef";
process.env.LIBRARY_FENNEC_SECRET = SECRET;
process.env.LIBRARY_ORIGIN = "https://library.test.invalid";
process.env.ALLOWED_EMAIL_DOMAINS = "ours.test";

describe("the client door", () => {
  let db: typeof import("@/db/client").db;
  let schema: typeof import("@/db/schema");
  let m: typeof import("@/modules/library/client-door");

  const stamp = Date.now().toString(36);
  const [companyId, otherId] = [newId("cmp"), newId("cmp")];
  const [owner, member, lead, gone] = [newId("usr"), newId("usr"), newId("usr"), newId("usr")];
  const [mona, silent, left, elsewhere] = [newId("cnt"), newId("cnt"), newId("cnt"), newId("cnt")];
  const email = (who: string) => `${who}-${stamp}@santini.test`;
  let let_in: DoorLetIn[] = [];
  let shut: DoorShutOut[] = [];
  let mail = true;

  beforeAll(async () => {
    ({ db } = await import("@/db/client"));
    schema = await import("@/db/schema");
    m = await import("@/modules/library/client-door");
    const user = (id: string, over: object = {}) => ({ id, email: `${id.toLowerCase()}@ours.test`, name: `User ${id}`, role: "member" as const, ...over });
    await db.insert(schema.users).values([user(owner), user(member), user(lead, { seesTeam: true }), user(gone, { role: "admin", disabledAt: new Date() })]);
    await db.insert(schema.companies).values([{ id: companyId, name: "Santini Tiles", accountOwnerId: owner }, { id: otherId, name: "Other" }]);
    const contact = (id: string, name: string, over: object = {}) => ({ id, firstName: name, lastName: "Santini", companyId, email: email(name.toLowerCase()), normalizedEmail: email(name.toLowerCase()), ...over });
    await db.insert(schema.contacts).values([contact(mona, "Mona"), contact(silent, "Silent", { email: null, normalizedEmail: null }), contact(left, "Left", { archivedAt: new Date() }), contact(elsewhere, "Elsewhere", { companyId: otherId })]);
  });
  afterAll(() => vi.unstubAllGlobals());

  beforeEach(() => {
    [let_in, shut, mail] = [[], [], true];
    const person = (ask: DoorLetIn) => ({ id: "drp_1", contactId: ask.contact.id, name: ask.contact.name, email: ask.contact.email, by: ask.by.name, at: new Date().toISOString(), lastInAt: null });
    vi.stubGlobal("fetch", standInDoor("library", SECRET, [
      answers(doorRead, () => ({ address: "https://clients.ours.test/r/_c", mail, people: [] })),
      answers(doorLetIn, (ask) => (let_in.push(ask), mail ? { state: "in" as const, person: person(ask) } : { state: "no_mail" as const })),
      answers(doorShutOut, (ask) => (shut.push(ask), { state: "out" as const, rooms: 1, pages: 0 })),
    ]));
  });

  it("the client's owner and a Team lead let somebody in, at the address on their record", async () => {
    for (const userId of [owner, lead]) expect(await m.letClientIn(db, { companyId, contactId: mona, userId })).toMatchObject({ ok: true });
    expect(let_in[0]).toMatchObject({ orgId: "org_ours_test", company: { id: companyId, name: "Santini Tiles" }, contact: { id: mona, name: "Mona Santini", email: email("mona") }, by: { name: `User ${owner}` } });
    const kept = await db.select().from(schema.auditEvents).where(and(eq(schema.auditEvents.entityId, companyId), eq(schema.auditEvents.action, "company.client_let_in")));
    expect(kept).toHaveLength(2);
  });

  it("another colleague, and one switched off, let nobody in and shut nobody out", async () => {
    for (const userId of [member, gone]) {
      expect(await m.letClientIn(db, { companyId, contactId: mona, userId })).toMatchObject({ ok: false });
      expect(await m.shutClientOut(db, { companyId, personId: "drp_1", userId })).toMatchObject({ ok: false });
    }
    // Owning one client gives nothing at another.
    expect(await m.shutClientOut(db, { companyId: otherId, personId: "drp_1", userId: owner })).toMatchObject({ ok: false });
    expect([let_in, shut]).toEqual([[], []]);
  });

  it("nobody who is not at this client now, or has no address, is let in", async () => {
    for (const contactId of [silent, left, elsewhere, "cnt_none"]) expect(await m.letClientIn(db, { companyId, contactId, userId: owner })).toMatchObject({ ok: false });
    expect(let_in).toEqual([]);
  });

  it("says what stopped with somebody shut out", async () => {
    expect(await m.shutClientOut(db, { companyId, personId: "drp_1", userId: owner })).toEqual({ ok: true, notice: "They are signed out. One room or page shared with their address stopped opening for them." });
    expect(shut[0]).toMatchObject({ companyId, personId: "drp_1" });
  });

  it("claims nothing when Library cannot mail, is slow or away, or is an older build", async () => {
    mail = false;
    expect(await m.letClientIn(db, { companyId, contactId: mona, userId: owner })).toMatchObject({ ok: false, error: expect.stringContaining("cannot send email") });
    vi.stubGlobal("fetch", async () => { throw new TypeError("fetch failed"); });
    expect(await m.clientDoor(companyId)).toEqual({ state: "silent" });
    expect(await m.letClientIn(db, { companyId, contactId: mona, userId: owner })).toMatchObject({ ok: false, error: expect.stringContaining("not known") });
    vi.stubGlobal("fetch", standInDoor("library", SECRET, [answers(doorRead, () => refuse("unknown_org", 403))]));
    expect(await m.clientDoor(companyId)).toEqual({ state: "silent" });
    vi.stubGlobal("fetch", standInDoor("library", SECRET, []));
    expect(await m.clientDoor(companyId)).toEqual({ state: "off" });
  });
});
