import { randomBytes } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { newId } from "@/common/ids";
import type { InvitationMailer } from "@/modules/email/send";

/**
 * What must hold: nobody is mailed unless the act says `send`, a second press makes and mails nothing new, a
 * link that was mailed is not also handed back, and somebody already here is never lowered, reinstated or
 * mailed by mistake.
 */

const tag = () => randomBytes(4).toString("hex");

describe("bringing people in", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let grants: typeof import("@/modules/grants/service");
  let bring: typeof import("@/modules/invitations/bring-in");
  let home: string;
  let createdHome = false;
  let actor: string;
  const ids: string[] = [];
  const addresses: string[] = [];

  const address = () => {
    const email = `${tag()}@bring-in.test`;
    addresses.push(email);
    return email;
  };
  async function person(fields: { kind?: "person" | "agent"; status?: "active" | "suspended" } = {}): Promise<{ id: string; email: string }> {
    const id = newId("idn");
    const email = address();
    ids.push(id);
    await sql`insert into identities (id,email,org_id,kind,status,owner_identity_id) values (${id}, ${email}, ${home}, ${fields.kind ?? "person"}, ${fields.status ?? "active"}, ${fields.kind === "agent" ? actor : null})`;
    return { id, email };
  }
  const held = async (id: string) => Object.fromEntries((await grants.grantsForIdentity(db, id)).map((grant) => [grant.app, grant.role]));
  const sender = (ok: (to: string) => boolean = () => true) => {
    const sent: Array<{ to: string; url: string; kind: string }> = [];
    const mailer: InvitationMailer = async (to, url, mail) => {
      sent.push({ to, url, kind: mail.kind });
      return ok(to) ? { ok: true } : { ok: false, detail: "refused by the test" };
    };
    return { sent, mailer };
  };
  const invite = (emails: string[], opts: { send: boolean; apps?: Array<{ app: "fennec" | "recall" | "corsac"; role: string }> }, mailer: InvitationMailer | null) =>
    bring.bringPeopleIn(db, { people: emails.map((email) => ({ email })), orgId: home, apps: opts.apps ?? [{ app: "fennec", role: "member" }], actorIdentityId: actor, send: opts.send }, mailer);

  beforeAll(async () => {
    // Nothing here may reach a product or a mail service.
    vi.stubGlobal("fetch", async () => {
      throw new Error("no network in this suite");
    });
    ({ db, sql } = await import("@/db/client"));
    grants = await import("@/modules/grants/service");
    bring = await import("@/modules/invitations/bring-in");
    const [org] = await sql`select id from orgs where kind='home'`;
    home = org?.id ?? newId("org");
    if (!org) {
      createdHome = true;
      await sql`insert into orgs(id,name,kind) values (${home}, 'Bring in test', 'home')`;
    }
    actor = newId("idn");
    await sql`insert into identities (id,email,org_id,name) values (${actor}, ${`${tag()}@bring-in.test`}, ${home}, 'Inviting Owner')`;
  });
  afterEach(async () => {
    for (const email of addresses.splice(0)) await sql`delete from invitations where email=${email}`;
    for (const id of ids.splice(0)) await sql`delete from identities where id=${id}`;
  });
  afterAll(async () => {
    await sql`delete from invitations where invited_by=${actor}`;
    await sql`delete from identities where id=${actor}`;
    if (createdHome) await sql`delete from orgs where id=${home}`;
    vi.unstubAllGlobals();
    await sql.end();
  });

  it("mails nobody when the act does not say send, even with a sender at hand", async () => {
    const { sent, mailer } = sender();
    const [a, b] = [address(), address()];
    const out = await invite([a, b], { send: false }, mailer);
    expect(sent).toEqual([]);
    expect(out.map((p) => [p.result, p.mail])).toEqual([["invited", "not_asked"], ["invited", "not_asked"]]);
    for (const p of out) expect(p.url).toMatch(/\/invite\/[A-Za-z0-9_-]+$/);
    const rows = await sql`select mailed_at from invitations where email in ${sql([a, b])}`;
    expect(rows.map((row) => row.mailed_at)).toEqual([null, null]);
  });

  it("with send, mails each new person their own link once, records it, and does not hand the link back", async () => {
    const { sent, mailer } = sender();
    const [a, b] = [address(), address()];
    const out = await invite([a, b], { send: true }, mailer);
    expect(sent.map((m) => [m.to, m.kind])).toEqual([[a, "invitation"], [b, "invitation"]]);
    expect(new Set(sent.map((m) => m.url)).size).toBe(2);
    expect(out.map((p) => [p.result, p.mail, p.url])).toEqual([["invited", "sent", undefined], ["invited", "sent", undefined]]);
    const rows = await sql`select mailed_at from invitations where email in ${sql([a, b])}`;
    expect(rows.every((row) => row.mailed_at !== null)).toBe(true);
  });

  it("a second press with the same list makes no new invitation and sends no second mail", async () => {
    const { sent, mailer } = sender();
    const a = address();
    await invite([a], { send: true }, mailer);
    const again = await invite([a], { send: true }, mailer);
    expect(sent).toHaveLength(1);
    expect(again[0]).toMatchObject({ result: "unchanged", mail: "none" });
    expect(again[0]!.url).toBeUndefined();
    // It was not replaced.
    const rows = await sql`select revoked_at from invitations where email=${a}`;
    expect(rows).toHaveLength(1);
    expect(rows[0]!.revoked_at).toBeNull();
  });

  it("two presses that arrive together make one invitation and one mail", async () => {
    const { sent, mailer } = sender();
    const a = address();
    const both = await Promise.all([invite([a], { send: true }, mailer), invite([a], { send: true }, mailer)]);
    expect(both.map((out) => out[0]!.result).sort()).toEqual(["invited", "unchanged"]);
    expect(sent).toHaveLength(1);
    expect(await sql`select 1 from invitations where email=${a}`).toHaveLength(1);
  });

  it("says so and hands over the link when there is no sender, or the mail does not go out", async () => {
    const a = address();
    const none = await invite([a], { send: true }, null);
    expect(none[0]).toMatchObject({ result: "invited", mail: "no_sender" });
    expect(none[0]!.url).toBeDefined();

    const b = address();
    const { mailer } = sender(() => false);
    const failed = await invite([b], { send: true }, mailer);
    expect(failed[0]).toMatchObject({ result: "invited", mail: "failed" });
    expect(failed[0]!.url).toBeDefined();
    const [row] = await sql`select mailed_at from invitations where email=${b}`;
    expect(row!.mailed_at).toBeNull();
  });

  it("stops trying a sender that keeps refusing, and still invites everybody", async () => {
    const { sent, mailer } = sender(() => false);
    const list = [address(), address(), address(), address(), address()];
    const out = await invite(list, { send: true }, mailer);
    expect(sent).toHaveLength(3);
    expect(out.every((p) => p.result === "invited" && p.mail === "failed" && p.url !== undefined)).toBe(true);
  });

  it("gives somebody already here only what they lack, and never lowers what they hold", async () => {
    const { sent, mailer } = sender();
    const here = await person();
    await grants.grantApp(db, { identityId: here.id, app: "fennec", role: "admin", actorIdentityId: null });
    const out = await invite([here.email], { send: true, apps: [{ app: "fennec", role: "member" }, { app: "corsac", role: "member" }] }, mailer);
    expect(await held(here.id)).toEqual({ fennec: "admin", corsac: "member" });
    expect(out[0]).toMatchObject({ result: "given", mail: "sent", apps: [{ app: "corsac", role: "member" }] });
    // Somebody with an account is sent to sign in, never an invitation link.
    expect(sent).toEqual([{ to: here.email, url: expect.stringMatching(/\/profile$/), kind: "access" }]);
    expect(await sql`select 1 from invitations where email=${here.email}`).toHaveLength(0);

    const again = await invite([here.email], { send: true, apps: [{ app: "corsac", role: "member" }] }, mailer);
    expect(again[0]).toMatchObject({ result: "unchanged", mail: "none" });
    expect(sent).toHaveLength(1);
  });

  it("leaves out a suspended person and an agent, mails neither, and goes on with the rest", async () => {
    const { sent, mailer } = sender();
    const suspended = await person({ status: "suspended" });
    const agent = await person({ kind: "agent" });
    const fresh = address();
    const out = await invite([suspended.email, agent.email, fresh], { send: true }, mailer);
    expect(out.map((p) => [p.result, p.mail])).toEqual([["refused", "none"], ["refused", "none"], ["invited", "sent"]]);
    expect(sent.map((m) => m.to)).toEqual([fresh]);
    expect(await held(suspended.id)).toEqual({});
    expect(await held(agent.id)).toEqual({});
    const [row] = await sql`select status from identities where id=${suspended.id}`;
    expect(row!.status).toBe("suspended");
  });

  it("refuses the whole list before anybody is invited when a level is not the product's own word", async () => {
    const { sent, mailer } = sender();
    const a = address();
    await expect(invite([a], { send: true, apps: [{ app: "fennec", role: "owner" }] }, mailer)).rejects.toThrow(/not a role/);
    expect(sent).toEqual([]);
    expect(await sql`select 1 from invitations where email=${a}`).toHaveLength(0);
  });

  it("copies another person's products for Same as, and never their level for Admin", async () => {
    const model = await person();
    await grants.grantApp(db, { identityId: model.id, app: "management", role: "owner", actorIdentityId: null });
    await grants.grantApp(db, { identityId: model.id, app: "recall", role: "admin", actorIdentityId: null });
    expect(await bring.levelsLike(db, model.id, ["management", "recall", "fennec"])).toEqual([{ app: "recall", role: "admin" }]);
  });
});
