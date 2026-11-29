import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { closeDb, getDb } from "@/lib/db/client";
import { roomQuestions, rooms as roomsTable } from "@/lib/db/schema";
import { blobStore } from "@/lib/files/store";
import { itemView, liveItems } from "@/lib/rooms/deliver";
import { frontData } from "@/lib/rooms/front-data";
import { frontPage } from "@/lib/rooms/front-page";
import { gateView } from "@/lib/rooms/gate/engine";
import { setItemOpens } from "@/lib/rooms/gate/manage";
import { invite } from "@/lib/rooms/invitees";
import { addItem } from "@/lib/rooms/items";
import { previewRoomLink } from "@/lib/rooms/links";
import { createRoom, requireRoomManager, sourceSpaceIds } from "@/lib/rooms/rooms";
import { roomCall } from "@/lib/rooms/visits/ingest";
import { seedArtifact } from "@/lib/test/artifacts";
import { asBefore0096, seedRoomWorld, writeDoc, type RoomWorld } from "@/lib/test/rooms";
import { setTemplateScope } from "@/lib/templates/mark";
import { GET as logoRoute } from "@/app/(outside)/r/[token]/logo/route";
import { frontFromLayout } from "./front-design";
import { publishRoom, setRoomLook, unpublishRoom } from "./rooms";
import { visitRoom } from "./visitor";
import { customHome, customRoomPlan } from "./custom";
import { resolveItem } from "./elements";

/**
 * A custom room on the server (docs/rooms.md, "A custom room"; docs/artifacts.md, "Room elements"): which rooms are
 * one, what their page is told of the room (never more than the standard list shows this reader), what a page
 * leaves for the room to draw, and that a question from a custom room goes by the room's own call and limits.
 */
const PLAIN = `<!doctype html><html><body><section data-section="hello"><h1>Welcome</h1><p>Everything is listed below this page.</p></section></body></html>`;
const PLACED = `<!doctype html><html><body><h1>Welcome</h1><button data-room-item="Working with us">Start</button><div data-room-items></div><div data-room-ask></div></body></html>`;
const LINKS_ONLY = `<!doctype html><html><body><h1>Welcome</h1><a data-room-item="Working with us">Start</a></body></html>`;

// The logo's route reads the visit cookie from the request: here there is none.
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));

let w: RoomWorld;
let pricing: string;
const db = () => getDb();

async function roomWith(html: string, opts: { gateHome?: boolean } = {}) {
  const home = (await seedArtifact(w.owner, w.space.id, { title: "The room", html })).pageId;
  const roomId = await asBefore0096(await createRoom(db(), w.owner, { spaceId: w.space.id, preset: "deal", name: "Apex: the proposal", preparedFor: "Apex Rigging" }));
  const homeItem = await addItem(db(), w.owner, roomId, { pageId: home, version: "latest", isHome: true, title: "The room" });
  await addItem(db(), w.owner, roomId, { pageId: w.doc, version: "latest", title: "Working with us" });
  const shut = await addItem(db(), w.owner, roomId, { pageId: pricing, version: "latest", title: "Pricing" });
  await setItemOpens(db(), w.owner, shut, "nda");
  if (opts.gateHome) await setItemOpens(db(), w.owner, homeItem, "nda");
  const visitor = await invite(db(), w.owner, roomId, { name: "Zia Kruger", email: `zia-${roomId.toLowerCase()}@apex.test`, send: false });
  return { roomId, homeItem, token: new URL(visitor.link).pathname.split("/")[2]!, inviteeId: visitor.inviteeId };
}

/** What the visitor's page computes for a reader: the views, the list, and the plan for the home. */
async function served(roomId: string, reader: { id: string; email: string }) {
  const { room } = await requireRoomManager(db(), w.owner, roomId);
  const items = await liveItems(db(), room);
  const sources = await sourceSpaceIds(db(), room);
  const gate = await gateView(db(), room, reader.id, { visitor: reader });
  const views = await Promise.all(items.map((item) => itemView(db(), room, reader, item, sources, gate)));
  const sections = frontData(frontPage(views, { fields: { first_name: "Zia", last_name: "Kruger", name: "Zia Kruger", company: "Apex Rigging", email: reader.email } }), gate);
  const home = customHome(views.find((v) => v.item.isHome));
  return { room, sections, home, plan: home ? await customRoomPlan(db(), blobStore(), room.organisationId, { pageId: home.page.id, versionId: home.version.id }, sections) : null };
}

beforeAll(async () => {
  w = await seedRoomWorld();
  pricing = await writeDoc(w.org, w.space.id, w.owner, "Pricing", "# Pricing\n\nThe secret figure is 4,200,000 rand, payable in three parts.");
});
afterAll(closeDb);

describe("a custom room", () => {
  it("is a room whose home is an interactive page served open, and tells its page only what the list shows", async () => {
    const r = await roomWith(PLACED);
    const { home, plan } = await served(r.roomId, { id: r.inviteeId, email: "zia@apex.test" });
    expect(home).not.toBeNull();
    expect(plan!.items.map((i) => i.title)).toEqual(["Working with us", "Pricing"]);
    const shut = plan!.items.find((i) => i.title === "Pricing")!;
    expect(shut.shut).toBe(true);
    expect(shut.about).toBeNull();
    expect(shut.kind).toBeNull();
    expect(shut.opens).toBeTruthy();
    // Nothing of the shut item's body, and no id of anything, is in what the frame is told.
    const told = JSON.stringify(plan!.items);
    expect(told).not.toContain("4,200,000");
    expect(told).not.toMatch(/rit_|pge_|ver_|usr_/);
    expect(told).not.toContain(r.token);
  });

  it("a home that is shut is no custom room: the standard pages and the gate's prompt stand", async () => {
    const r = await roomWith(PLACED, { gateHome: true });
    const { home, plan } = await served(r.roomId, { id: r.inviteeId, email: "zia@apex.test" });
    expect(home).toBeNull();
    expect(plan).toBeNull();
  });

  it("a page that places nothing leaves everything to the room, and one that places it all leaves nothing", async () => {
    const plain = await roomWith(PLAIN);
    expect((await served(plain.roomId, { id: plain.inviteeId, email: "zia@apex.test" })).plan!.needs).toEqual({ items: true, ask: true });
    const placed = await roomWith(PLACED);
    expect((await served(placed.roomId, { id: placed.inviteeId, email: "zia@apex.test" })).plan!.needs).toEqual({ items: false, ask: false });
  });

  it("a page whose links miss an item still gives a way to it", async () => {
    const r = await roomWith(LINKS_ONLY);
    const { plan } = await served(r.roomId, { id: r.inviteeId, email: "zia@apex.test" });
    expect(plan!.used.links).toEqual(["Working with us"]);
    // "Pricing" is named by no link and listed by no list: the room draws its own way in.
    expect(plan!.needs).toEqual({ items: true, ask: true });
  });

  it("a name from the frame is looked up among this reader's own items, never another room's", async () => {
    const a = await roomWith(PLACED);
    const { plan } = await served(a.roomId, { id: a.inviteeId, email: "zia@apex.test" });
    expect(resolveItem(plan!.items, "Working with us")?.key).toBe(plan!.items[0]!.key);
    expect(resolveItem(plan!.items, "The room")).toBeNull();
    expect(resolveItem(plan!.items, "Who we are")).toBeNull();
  });

  it("a question from a custom room goes by the room's own call: recorded for the visitor on the home, refused in a preview", async () => {
    const r = await roomWith(PLACED);
    const call = (token: string, body: Record<string, unknown>) => roomCall(db(), "ask", { token, cookie: undefined, contentType: "application/json", body: JSON.stringify(body), userAgent: "Mozilla/5.0 (Macintosh) Safari/605.1.15" });
    const sent = await call(r.token, { item: r.homeItem, body: "When can we start?" });
    expect("json" in sent && sent.status).toBe(200);
    const rows = await db().select().from(roomQuestions).where(eq(roomQuestions.roomId, r.roomId));
    expect(rows.map((q) => [q.inviteeId, q.itemId, q.body])).toEqual([[r.inviteeId, r.homeItem, "When can we start?"]]);
    // A manager's preview sends nothing, whatever the frame hands over.
    const preview = new URL((await previewRoomLink(db(), w.owner, r.roomId)).link).pathname.split("/")[2]!;
    const refused = await call(preview, { item: r.homeItem, body: "From a preview" });
    expect(refused.status).toBe(403);
    expect(await db().select().from(roomQuestions).where(eq(roomQuestions.roomId, r.roomId))).toHaveLength(1);
  });

  it("says which of the room's name, sender and welcome message its page places", async () => {
    const all = await roomWith(`<!doctype html><html><body><h1 data-room-name></h1><div data-room-sender></div><div data-room-note></div><div data-room-items></div><div data-room-ask></div></body></html>`);
    expect((await served(all.roomId, { id: all.inviteeId, email: "zia@apex.test" })).plan!.used).toMatchObject({ name: true, sender: true, note: true });
    const none = await roomWith(PLACED);
    expect((await served(none.roomId, { id: none.inviteeId, email: "zia@apex.test" })).plan!.used).toMatchObject({ name: false, sender: false, note: false });
  });

  it("a saved layout carries its room elements to another room, and a link naming an item that room lacks is named to its owner and never left dead", async () => {
    // A layout designed for one client: it names that room's items.
    const layout = (await seedArtifact(w.owner, w.space.id, { title: "Our room layout", html: `<!doctype html><html><body><h1 data-room-name></h1><div data-room-note></div><div data-room-sender></div><button data-room-item="Working with us">Start</button><a data-room-item="Case study: Acme">Acme</a><div data-room-ask></div></body></html>` })).pageId;
    await setTemplateScope(db(), w.owner, layout, "space");
    const roomId = await createRoom(db(), w.owner, { spaceId: w.space.id, preset: "deal", name: "Borealis: the proposal", preparedFor: "Borealis" });
    await addItem(db(), w.owner, roomId, { pageId: w.doc, version: "latest", title: "Working with us" });
    await addItem(db(), w.owner, roomId, { pageId: pricing, version: "latest", title: "Pricing" });
    const made = await frontFromLayout(db(), w.owner, roomId, layout);
    expect(made.pageId).not.toBe(layout);
    const { plan } = await served(roomId, { id: "nobody", email: "" });
    // The copy places what the layout placed.
    expect(plan!.used).toMatchObject({ name: true, sender: true, note: true, ask: true, links: ["Working with us", "Case study: Acme"] });
    // The item this room lacks is named for its owner; and since no link reaches Pricing, the room draws its own way in to it.
    expect(plan!.missing).toEqual(["Case study: Acme"]);
    expect(plan!.needs).toEqual({ items: true, ask: false });
    expect(resolveItem(plan!.items, "Case study: Acme")).toBeNull();
  });

  it("the steps on the way in are given the room's logo, and a link that opens nothing is given none", async () => {
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
    const roomId = await createRoom(db(), w.owner, { spaceId: w.space.id, preset: "deal", name: "Cygnus: the proposal", preparedFor: "Cygnus" });
    await addItem(db(), w.owner, roomId, { pageId: w.doc, version: "latest", title: "Working with us" });
    await setRoomLook(db(), w.owner, roomId, { source: "manual", accent: "#b3261e" });
    await db().update(roomsTable).set({ logo: png, logoType: "image/png", logoSha256: createHash("sha256").update(png).digest("hex") }).where(eq(roomsTable.id, roomId));
    const logo = async (token: string) => (await logoRoute(new Request(`https://rooms.test/r/${token}/logo`), { params: Promise.resolve({ token }) })).status;
    const person = async () => new URL((await invite(db(), w.owner, roomId, { name: "Zia Kruger", email: `zia-${Math.random().toString(36).slice(2)}@cygnus.test`, send: false })).link).pathname.split("/")[2]!;
    // A draft answers at no link, so its logo is not served either.
    await publishRoom(db(), w.owner, roomId, "open", { items: 1, lockedForEveryone: 0 });
    const { room } = await requireRoomManager(db(), w.owner, roomId);
    expect(room.openLink).toBe(true);
    const zia = await person();
    expect(await logo(zia)).toBe(200);
    // Checking the address on every visit: the step before the room wears the logo too.
    await db().update(roomsTable).set({ openLink: null, verifyEveryVisit: true }).where(eq(roomsTable.id, roomId));
    expect((await visitRoom(db(), zia, undefined)).step).toBe("verify");
    expect(await logo(zia)).toBe(200);
    // Closed: the page names the organisation and wears its look.
    await unpublishRoom(db(), w.owner, roomId);
    expect((await visitRoom(db(), zia, undefined)).step).toBe("closed");
    expect(await logo(zia)).toBe(200);
    // Nothing for a link that is no link, whatever room exists.
    expect(await logo("healthcheck-not-a-token")).toBe(404);
    expect(await logo("A".repeat(43))).toBe(404);
  });
});
