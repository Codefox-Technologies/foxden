/**
 * Fixtures for visits' tests (lib/rooms/visits/*.int.test.ts): a room with a doc in sections, a PDF, and an
 * artifact home, three invitees, a fake clock driving the tracking calls, and stand-ins for Resend and
 * Slack on local ports (never a real mail, never a real Slack message) behind the delivery lane.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { eq, sql } from "drizzle-orm";
import { randomId } from "@codefox/shared/ids/index.ts";
import { getDb } from "@/lib/db/client";
import { jobOutbox, rooms } from "@/lib/db/schema";
import { roomHandlers } from "@/lib/outbox/handlers/rooms";
import { createDeliveryLane } from "@/lib/outbox/worker";
import { invite } from "@/lib/rooms/invitees";
import { addItem } from "@/lib/rooms/items";
import { createRoom } from "@/lib/rooms/rooms";
import { roomCall, type Call } from "@/lib/rooms/visits/ingest";
import { asBefore0096, seedRoomWorld, writeDoc, type RoomWorld } from "@/lib/test/rooms";

export const SAFARI_MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15";

export interface VisitWorld extends RoomWorld {
  roomId: string;
  channel: string;
  items: { who: string; forApex: string; deck: string; home: string };
  tokens: { willem: string; zia: string; ravi: string };
  inviteeIds: { willem: string; zia: string; ravi: string };
}

const tokenOf = (link: string) => new URL(link).pathname.split("/")[2]!;

/** The old room's test world, in Library: Apex's room with three people invited (only Willem's company named). */
export async function seedVisitWorld(): Promise<VisitWorld> {
  const db = getDb();
  const w = await seedRoomWorld();
  const who = await writeDoc(w.org, w.space.id, w.owner, "Who we are", "Open body.\n\n## What we do\n\nMore.\n\n## The company\n\nMore still.");
  const roomId = await asBefore0096(await createRoom(db, w.owner, { spaceId: w.space.id, preset: "deal", name: "Apex Rigging: the proposal", preparedFor: "Apex Rigging" }));
  const home = await addItem(db, w.owner, roomId, { pageId: w.artifact, version: "latest", isHome: true, title: "Welcome" });
  const whoItem = await addItem(db, w.owner, roomId, { pageId: who, version: "latest" });
  const forApex = await addItem(db, w.owner, roomId, { pageId: w.doc, version: "latest", title: "For Apex" });
  const deck = await addItem(db, w.owner, roomId, { pageId: w.deck, version: "latest", title: "The deck" });
  const channel = `#visits-${randomId(8).toLowerCase().replace(/[^a-z0-9]/g, "x")}`;
  await db.update(rooms).set({ slackChannel: channel }).where(eq(rooms.id, roomId));
  const willem = await invite(db, w.owner, roomId, { name: "Willem Steyn", email: "willem@apex.test", company: "Apex Rigging", role: "Sales and Marketing Executive", send: false });
  const zia = await invite(db, w.owner, roomId, { name: "Zia Kruger", email: "zia@apex.test", role: "Ops", send: false });
  const ravi = await invite(db, w.owner, roomId, { name: "Ravi Moodley", email: "ravi@apex.test", role: "Head of ICT", send: false });
  return {
    ...w,
    roomId,
    channel,
    items: { who: whoItem, forApex, deck, home },
    tokens: { willem: tokenOf(willem.link), zia: tokenOf(zia.link), ravi: tokenOf(ravi.link) },
    inviteeIds: { willem: willem.inviteeId, zia: zia.inviteeId, ravi: ravi.inviteeId },
  };
}

/** A clock the calls read, moved by hand. */
export interface Clock {
  t: number;
}

/** One tracking call as the browser makes it, at the clock's time; answers the JSON (or the 303's location). */
export async function post(clock: Clock, token: string, call: Call, body: Record<string, unknown> | string, opts: { contentType?: string; ua?: string; cookie?: string } = {}): Promise<Record<string, unknown> & { status: number }> {
  const a = await roomCall(getDb(), call, { token, cookie: opts.cookie, contentType: opts.contentType ?? "application/json", body: typeof body === "string" ? body : JSON.stringify(body), userAgent: opts.ua ?? SAFARI_MAC }, new Date(clock.t));
  return "location" in a ? { status: a.status, location: a.location } : { status: a.status, ...a.json };
}

/** Open an item and read it for `seconds`, one 15-second beat at a time, on the fake clock (the old room's `readFor`). */
export async function readFor(w: VisitWorld, clock: Clock, token: string, opts: { sid?: string; item?: string; seconds: number; section?: string; depth?: number }): Promise<string> {
  const item = opts.item ?? w.items.who;
  const opened = await post(clock, token, "open", { sid: opts.sid, item });
  const sid = opened.sid as string;
  for (let left = opts.seconds; left > 0; left -= 15) {
    const n = Math.min(15, left);
    clock.t += n * 1000;
    await post(clock, token, "beat", { sid, item, active: n, sections: { [opts.section ?? "what-we-do"]: n }, depth: opts.depth ?? 1 });
  }
  return sid;
}

export interface Received {
  to?: string[];
  subject?: string;
  text?: string;
  channel?: string;
  key: string | null;
}

export interface Stand {
  url: string;
  got: Received[];
  /** While it answers true for a request, the request is recorded and refused. */
  failing: (r: Received) => boolean;
  close(): Promise<void>;
}

/** A stand-in for Resend (`/emails`) or Slack (`/api/chat.postMessage`) on a local port. */
export async function stand(kind: "resend" | "slack"): Promise<Stand> {
  const s: Stand = { url: "", got: [], failing: () => false, close: async () => {} };
  const server: Server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const body = JSON.parse(raw) as Record<string, unknown>;
      const r: Received = { ...(body as object), key: (req.headers["idempotency-key"] as string | undefined) ?? null };
      s.got.push(r);
      const fail = s.failing(r);
      if (kind === "resend") res.writeHead(fail ? 500 : 200, { "content-type": "application/json" }).end(fail ? '{"message":"down"}' : '{"id":"email_test"}');
      else res.writeHead(200, { "content-type": "application/json" }).end(fail ? '{"ok":false,"error":"service_unavailable"}' : '{"ok":true}');
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  s.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  s.close = () => new Promise<void>((r) => server.close(() => r()));
  return s;
}

/** The delivery lane's room handlers against the stand-ins, run until nothing more is due. */
export async function deliver(mail: Stand, slack: Stand): Promise<void> {
  const lane = createDeliveryLane(getDb(), { handlers: [roomHandlers({ apiUrl: mail.url, slackUrl: slack.url })] });
  for (let i = 0; i < 20 && (await lane.tick("visits-test")) > 0; i++);
}

/** A job's backoff passed: due now. */
export const dueNow = (id: string) => getDb().update(jobOutbox).set({ runAt: sql`now()` }).where(eq(jobOutbox.id, id));

/** This room's alert jobs. */
export async function alertJobs(w: VisitWorld, kind: "email" | "slack") {
  const rows = await getDb().select().from(jobOutbox).where(eq(jobOutbox.kind, `library.deliver.${kind}.room-alert`));
  return rows.filter((r) => (kind === "slack" ? r.payload.roomId === w.roomId : r.payload.userId === w.owner.id));
}
