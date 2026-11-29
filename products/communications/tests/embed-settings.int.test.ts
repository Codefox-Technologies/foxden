import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { login, provisionUser } from "@/lib/auth/service";
import type { StaffUser } from "@/lib/auth/types";
import { createDatabase, type Database } from "@/lib/db/client";
import { inboxGrants } from "@/lib/db/schema";
import { EMBED_DEFAULTS, embedForSlug, embedSettingsRow, getEmbedSettings, setEmbedSettings } from "@/lib/embed/settings";
import { GET as embedGet, PATCH as embedPatch } from "@/app/api/inboxes/[id]/embed/route";
import { prepareTestDatabase, resetTestDatabase, TEST_DATABASE_URL } from "./helpers/database";

const INBOX = "00000000-0000-4000-8000-000000000001";
let db: Database;
let close: () => Promise<void>;
let admin: StaffUser;
let member: StaffUser;

beforeAll(async () => {
  process.env.APP_SECRET = "a-communications-test-secret-long-enough";
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  process.env.BASE_URL = "https://chat.example.test";
  process.env.ORG_NAME = "Example team";
  await prepareTestDatabase();
  ({ db, close } = createDatabase(TEST_DATABASE_URL));
});
afterAll(async () => { await close(); });
beforeEach(async () => {
  await resetTestDatabase();
  admin = await provisionUser(db, { email: "admin@example.test", password: "admin-password-12", name: "Admin", role: "admin" });
  member = await provisionUser(db, { email: "member@example.test", password: "member-password-12", name: "Member", role: "member" });
  await db.insert(inboxGrants).values({ inboxId: INBOX, userId: member.id });
});

describe("embed settings", () => {
  it("reads defaults with no row: title and accent inherit, revision 0, not embeddable", async () => {
    const view = await getEmbedSettings(db, member, INBOX);
    expect(view).toMatchObject({ revision: 0, allowedOrigins: [], title: null, accent: null, greeting: EMBED_DEFAULTS.greeting, emailField: "optional", launcherPosition: "right", markImage: null, embeddable: false, originsMax: 20 });
    expect(view.appearance).toMatchObject({ title: "Example team", accent: "#8F6295", ink: "#FFFFFF", position: "right" });
    // Running alone there is no company brand to inherit, so the accent is Culpeo's own and there is no mark.
    expect(view.companyBrand).toEqual({ accent: null, markImage: null });
    expect(view.appearance.markImage).toBeNull();
    expect(view.instanceOrigin).toBe("https://chat.example.test");
    expect(view.snippet).toBe('<script src="https://chat.example.test/embed.js" data-inbox="general" async></script>');
    expect(view.previewPath).toBe("/embed/general/preview");
    expect(view.contrastRatio).toBeGreaterThan(4.5);
  });

  it("writes through an administrator, normalises origins, bumps the revision and records an audit event", async () => {
    const view = await setEmbedSettings(db, admin, { inboxId: INBOX, expectedRevision: 0, allowedOrigins: [" HTTPS://Www.Example.com ", "https://*.shop.example"], greeting: "Hi there.", accent: "#0b5fff", title: "Support" });
    expect(view).toMatchObject({ revision: 1, allowedOrigins: ["https://www.example.com", "https://*.shop.example"], greeting: "Hi there.", accent: "#0B5FFF", title: "Support", embeddable: true });
    expect(view.appearance.title).toBe("Support");
    const audit = await db.execute(sql`select action, actor_user_id, details from audit_events where inbox_id = ${INBOX}`);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ action: "embed_settings_changed", actor_user_id: admin.id });
    expect((audit[0]!.details as { fields: string[] }).fields.sort()).toEqual(["accent", "allowedOrigins", "greeting", "title"]);
    const again = await setEmbedSettings(db, admin, { inboxId: INBOX, expectedRevision: 1, title: null });
    expect(again).toMatchObject({ revision: 2, title: null, greeting: "Hi there." });
    expect(again.appearance.title).toBe("Example team");
  });

  it("rejects a stale revision, a member, and every invalid field with a sentence naming it", async () => {
    await setEmbedSettings(db, admin, { inboxId: INBOX, expectedRevision: 0, greeting: "One" });
    await expect(setEmbedSettings(db, admin, { inboxId: INBOX, expectedRevision: 0, greeting: "Two" })).rejects.toMatchObject({ code: "embed_settings_changed", status: 409 });
    await expect(setEmbedSettings(db, member, { inboxId: INBOX, expectedRevision: 1, greeting: "Two" })).rejects.toMatchObject({ status: 403 });
    await expect(setEmbedSettings(db, admin, { inboxId: INBOX, expectedRevision: 1, greeting: "" })).rejects.toMatchObject({ code: "invalid_embed_settings", message: expect.stringMatching(/greeting/i) });
    await expect(setEmbedSettings(db, admin, { inboxId: INBOX, expectedRevision: 1, introBody: "x".repeat(301) })).rejects.toMatchObject({ code: "invalid_embed_settings", message: expect.stringMatching(/intro/i) });
    await expect(setEmbedSettings(db, admin, { inboxId: INBOX, expectedRevision: 1, accent: "#FFF" })).rejects.toMatchObject({ code: "invalid_embed_settings", message: expect.stringMatching(/accent/i) });
    await expect(setEmbedSettings(db, admin, { inboxId: INBOX, expectedRevision: 1, allowedOrigins: ["http://example.com"] })).rejects.toMatchObject({ code: "invalid_origin" });
    await expect(setEmbedSettings(db, admin, { inboxId: INBOX, expectedRevision: 1, allowedOrigins: Array.from({ length: 21 }, (_, i) => `https://site${i}.example`) })).rejects.toMatchObject({ code: "invalid_embed_settings", message: expect.stringMatching(/20/) });
    await expect(setEmbedSettings(db, admin, { inboxId: INBOX, expectedRevision: 1, markImage: "data:image/svg+xml;base64,PHN2Zz4=" })).rejects.toMatchObject({ code: "invalid_embed_settings", message: expect.stringMatching(/png|jpeg|webp/i) });
    await expect(setEmbedSettings(db, admin, { inboxId: INBOX, expectedRevision: 1, markImage: `data:image/png;base64,${"A".repeat(360_000)}` })).rejects.toMatchObject({ code: "invalid_embed_settings", message: expect.stringMatching(/256/) });
    // Label smuggling: an SVG labelled image/png is refused by its bytes.
    await expect(setEmbedSettings(db, admin, { inboxId: INBOX, expectedRevision: 1, markImage: `data:image/png;base64,${Buffer.from("<svg onload='alert(1)'/>").toString("base64")}` })).rejects.toMatchObject({ code: "invalid_embed_settings" });
    await expect(setEmbedSettings(db, admin, { inboxId: INBOX, expectedRevision: 1, markImage: "data:image/png;base64,iVBORw0KGgo=" })).resolves.toMatchObject({ markImage: "data:image/png;base64,iVBORw0KGgo=" });
  });

  it("hides inboxes a member cannot see and resolves by slug for the frames", async () => {
    await db.execute(sql`insert into inboxes (id, name, slug) values ('00000000-0000-4000-8000-000000000002', 'Private', 'private')`);
    await expect(getEmbedSettings(db, member, "00000000-0000-4000-8000-000000000002")).rejects.toMatchObject({ status: 404 });
    await expect(embedSettingsRow(db, "00000000-0000-4000-8000-000000000009")).rejects.toMatchObject({ status: 404 });
    expect(await embedForSlug(db, "missing")).toBeNull();
    const found = await embedForSlug(db, "general");
    expect(found).toMatchObject({ inboxId: INBOX, slug: "general" });
    expect(found!.appearance.greeting).toBe(EMBED_DEFAULTS.greeting);
  });
});

describe("embed settings over HTTP", () => {
  async function staffCookie(email: string, password: string): Promise<string> {
    const session = await login(db, { email, password });
    return `communications_session=${encodeURIComponent(session.token)}`;
  }
  const context = { params: Promise.resolve({ id: INBOX }) };
  it("GET returns the view and PATCH writes with same-origin, identity and a large body allowed", async () => {
    const cookie = await staffCookie("admin@example.test", "admin-password-12");
    const get = await embedGet(new Request("https://chat.example.test/api/inboxes/x/embed", { headers: { cookie, "X-Communications-User": admin.id } }), context);
    expect(get.status).toBe(200);
    expect((await get.json()).data.revision).toBe(0);
    // A PNG by its signature (the mark is checked by its bytes), large enough to need the raised body limit.
    const mark = `data:image/png;base64,iVBORw0KGgoA${"A".repeat(119_988)}`;
    const patch = await embedPatch(new Request("https://chat.example.test/api/inboxes/x/embed", {
      method: "PATCH", headers: { cookie, "X-Communications-User": admin.id, origin: "https://chat.example.test", "content-type": "application/json" },
      body: JSON.stringify({ expectedRevision: 0, greeting: "Hello.", markImage: mark }),
    }), context);
    expect(patch.status).toBe(200);
    expect((await patch.json()).data).toMatchObject({ revision: 1, greeting: "Hello.", markImage: mark });
    const words = await embedPatch(new Request("https://chat.example.test/api/inboxes/x/embed", {
      method: "PATCH", headers: { cookie, "X-Communications-User": admin.id, origin: "https://chat.example.test", "content-type": "application/json" },
      body: JSON.stringify({ expectedRevision: 1, copy: { nameLabel: "Name", messagePlaceholder: "Type here…" } }),
    }), context);
    expect(words.status).toBe(200);
    const read = await embedGet(new Request("https://chat.example.test/api/inboxes/x/embed", { headers: { cookie, "X-Communications-User": admin.id } }), context);
    const view = (await read.json()).data;
    expect(view.copy).toEqual({ nameLabel: "Name", messagePlaceholder: "Type here…" });
    expect(view.appearance.copy).toMatchObject({ nameLabel: "Name", messagePlaceholder: "Type here…", sendLabel: "Send message" });
    const unknown = await embedPatch(new Request("https://chat.example.test/api/inboxes/x/embed", {
      method: "PATCH", headers: { cookie, "X-Communications-User": admin.id, origin: "https://chat.example.test", "content-type": "application/json" },
      body: JSON.stringify({ expectedRevision: 2, copy: { byline: "Mine" } }),
    }), context);
    expect(unknown.status).toBe(400);
    expect((await unknown.json()).error.message).toMatch(/byline/);
    const crossSite = await embedPatch(new Request("https://chat.example.test/api/inboxes/x/embed", {
      method: "PATCH", headers: { cookie, "X-Communications-User": admin.id, origin: "https://evil.example", "content-type": "application/json" },
      body: JSON.stringify({ expectedRevision: 1, greeting: "Nope." }),
    }), context);
    expect(crossSite.status).toBe(403);
  });
});
