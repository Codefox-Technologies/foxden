import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { eq, sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { jobOutbox } from "@/lib/db/schema";
import { emailHandlers } from "@/lib/outbox/handlers/email";
import { roomHandlers } from "@/lib/outbox/handlers/rooms";
import { createDeliveryLane } from "@/lib/outbox/worker";
import { roomCall, type Call } from "@/lib/rooms/visits/ingest";
import { ownBrowser, type RoomWorld } from "@/lib/test/rooms";

const SAFARI_MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15";

export interface VisitWorld extends RoomWorld {
  roomId: string;
  channel: string;
  items: { who: string; forApex: string; deck: string; home: string };
  tokens: { willem: string; zia: string; ravi: string };
  inviteeIds: { willem: string; zia: string; ravi: string };
}

export interface Clock {
  t: number;
}

export async function post(clock: Clock, token: string, call: Call, body: Record<string, unknown> | string, opts: { contentType?: string; ua?: string; cookie?: string } = {}): Promise<Record<string, unknown> & { status: number }> {
  // The person's own browser, which their link opens in (lib/rooms/visitor.ts `asksCode`), unless a test brings its own.
  const a = await roomCall(getDb(), call, { token, cookie: opts.cookie ?? (await ownBrowser(token)), contentType: opts.contentType ?? "application/json", body: typeof body === "string" ? body : JSON.stringify(body), userAgent: opts.ua ?? SAFARI_MAC }, new Date(clock.t));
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

interface Received {
  to?: string[];
  subject?: string;
  text?: string;
  channel?: string;
  key: string | null;
}

export interface Stand {
  url: string;
  got: Received[];
  failing: (r: Received) => boolean;
  close(): Promise<void>;
}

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

export async function deliver(mail: Stand, slack: Stand): Promise<void> {
  const lane = createDeliveryLane(getDb(), { handlers: [roomHandlers({ apiUrl: mail.url, slackUrl: slack.url }), emailHandlers({ apiUrl: mail.url })] });
  for (let i = 0; i < 20 && (await lane.tick("visits-test")) > 0; i++);
}

export const dueNow = (id: string) => getDb().update(jobOutbox).set({ runAt: sql`now()` }).where(eq(jobOutbox.id, id));
