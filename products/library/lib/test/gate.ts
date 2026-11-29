/**
 * Fixtures for the gate's tests (lib/rooms/gate/*.int.test.ts): a room in a
 * client space with a gated item and its locked cut, terms written as a doc, two invitees, a stand-in for
 * Resend on a local port (never a real mail), and a fake source outside Library for the engine's rules
 * about events and reconciliation (what phase 2's Corsac and Fennec steps will be).
 */
import { randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { and, eq } from "drizzle-orm";
import { z } from "zod/v3";
import { getDb, type Db } from "@/lib/db/client";
import { invitees } from "@/lib/db/schema";
import { gateHandlers } from "@/lib/outbox/handlers/gate";
import { roomHandlers } from "@/lib/outbox/handlers/rooms";
import { createDeliveryLane } from "@/lib/outbox/worker";
import type { AnyKind } from "@/lib/rooms/gate/steps";
import type { SourceFact } from "@/lib/rooms/gate/steps/step";
import { sourceState } from "@/lib/rooms/gate/steps/step";
import type { InviteeRow } from "@/lib/rooms/invitees";
import { invite } from "@/lib/rooms/invitees";
import { addItem } from "@/lib/rooms/items";
import { createRoom, roomById, type RoomRow } from "@/lib/rooms/rooms";
import { asBefore0096, seedRoomWorld, writeDoc, type RoomWorld } from "@/lib/test/rooms";

export interface GateWorld extends RoomWorld {
  room: RoomRow;
  /** A gated doc with a locked cut. */
  item: string;
  /** The terms, a doc with two versions. */
  terms: string;
  a: InviteeRow;
  b: InviteeRow;
  links: { a: string; b: string };
}

const tokenOf = (link: string) => new URL(link).pathname.split("/").filter(Boolean).pop()!;

export async function seedGateWorld(db: Db = getDb()): Promise<GateWorld> {
  const w = await seedRoomWorld();
  const roomId = await asBefore0096(await createRoom(db, w.owner, { spaceId: w.space.id, preset: "deal", name: "Apex Rigging: the proposal", preparedFor: "Apex Rigging" }));
  const short = await writeDoc(w.org, w.space.id, w.owner, "The proposal, in short", "# In short\n\nTwelve weeks.");
  const terms = await writeDoc(w.org, w.space.id, w.owner, "Mutual confidentiality", "# Confidentiality\n\nWhat you read here stays between us.", "# Confidentiality\n\nWhat you read here stays between us, for two years.");
  const item = await addItem(db, w.owner, roomId, { pageId: w.doc, version: "latest", title: "The proposal", summary: "The whole proposal.", gated: true, lockedPageId: short, lockedVersion: "latest" });
  const ia = await invite(db, w.owner, roomId, { name: "Willem de Klerk", email: "willem@apex.test", company: "Apex Rigging", send: false });
  const ib = await invite(db, w.owner, roomId, { name: "Zia Naidoo", email: "zia@apex.test", company: "Apex Rigging", send: false });
  const row = async (id: string) => (await db.select().from(invitees).where(and(eq(invitees.id, id))))[0]!;
  return { ...w, room: (await roomById(db, roomId))!, item, terms, a: await row(ia.inviteeId), b: await row(ib.inviteeId), links: { a: tokenOf(ia.link), b: tokenOf(ib.link) } };
}

export interface Mailbox {
  mails: Array<{ to: string[]; subject: string; text: string }>;
  /** Runs the delivery lane's room and gate mail once, as the extractor would, to the stand-in. */
  deliver(db?: Db): Promise<void>;
  last(to: string): { subject: string; text: string } | undefined;
  close(): Promise<void>;
}

export async function mailbox(): Promise<Mailbox> {
  const mails: Mailbox["mails"] = [];
  const server: Server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      mails.push(JSON.parse(raw));
      res.writeHead(200, { "content-type": "application/json" }).end('{"id":"email_test"}');
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const apiUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    mails,
    async deliver(db = getDb()) {
      // One at a time, oldest first, so the newest mail to an address is the last to arrive: a batch sends
      // at once, and a mail an earlier test left queued could land after the one a test just asked for.
      const lane = createDeliveryLane(db, { batch: 1, handlers: [roomHandlers({ apiUrl }), { jobs: gateHandlers({ apiUrl }).jobs, periodic: [] }] });
      for (let i = 0; i < 100 && (await lane.tick("gate-tests")) > 0; i++);
    },
    last: (to) => mails.filter((m) => m.to.includes(to)).at(-1),
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

export const codeIn = (text: string) => /\b(\d{6})\b/.exec(text)?.[1];

/**
 * A source outside Library, as phase 2's Corsac and Fennec steps will be: its truth per state (everyone's
 * under "", an invitee's under their id), how it answers (`ok`, `throw`, or `hang` past any budget), and
 * how many times it was read. Its kind evaluates as a signing step would: done while its state says so.
 * Each is named afresh, so the schedule's reads in one test never count another test's states.
 */
export function fakeSource(name = `fake-${randomBytes(6).toString("hex")}`) {
  const truth = new Map<string, SourceFact>();
  const s = { truth, mode: "ok" as "ok" | "throw" | "hang", connected: true, reads: 0 };
  const kind: AnyKind = {
    kind: name,
    label: "A document signed elsewhere",
    describe: "A test's own source.",
    title: "Sign the document",
    opensFor: { default: "everyone", choices: ["everyone", "each_person"] },
    connected: () => s.connected,
    source: {
      name,
      async read({ inviteeId, signal }) {
        s.reads++;
        if (s.mode === "throw") throw new Error("connect ECONNREFUSED");
        if (s.mode === "hang")
          return new Promise<SourceFact>((_, reject) => signal.addEventListener("abort", () => reject(new Error("aborted"))));
        return truth.get(inviteeId ?? "") ?? { done: false, why: "none" };
      },
    },
    schema: z.object({}).passthrough(),
    configure: async () => ({}),
    prepare: async () => null,
    evaluate: ({ step, records, invitee }) => {
      const st = sourceState(records, step, invitee.id);
      return st?.done ? { state: "done", at: st.sourceAt } : st ? { state: "waiting", on: null } : { state: "todo" };
    },
  };
  return Object.assign(s, { kind });
}
