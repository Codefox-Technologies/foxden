import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { getDb, type Db } from "@/lib/db/client";
import { gateHandlers } from "@/lib/outbox/handlers/gate";
import { roomHandlers } from "@/lib/outbox/handlers/rooms";
import { createDeliveryLane } from "@/lib/outbox/worker";

export interface Mailbox {
  mails: Array<{ to: string[]; subject: string; text: string }>;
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
