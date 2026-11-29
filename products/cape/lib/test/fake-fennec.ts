import { createServer, type Server } from "node:http";
import { CONTACT_LOOKUP_PATH, contactLookupRequestSchema, verifyContactLookup } from "@codefox/shared/contracts/contact-lookup.ts";

/**
 * TEST-ONLY: a Fennec that answers Cape's signed contact lookup (`lib/fennec/lookup.ts`) — verifying the shared signature,
 * answering from `people`, or down. Review F4 C1's suites dial through routes that read `env()`, so the fake listens on
 * the port the file's hoisted `FENNEC_ORIGIN` names (`fakeFennecPort`).
 */
export type FakePerson = { contactId: string; name: string; doNotCall?: boolean };
export interface FakeFennec { people: Map<string, FakePerson[]>; asked: string[]; down: boolean; close(): Promise<void> }

/** A port for this process's fake (one file at a time runs in it: `fileParallelism: false`). */
export const fakeFennecPort = () => 20_000 + (process.pid % 20_000);

export async function startFakeFennec(port: number, secret: string): Promise<FakeFennec> {
  const fake = { people: new Map<string, FakePerson[]>(), asked: [] as string[], down: false, server: null as Server | null };
  fake.server = createServer((req, res) => {
    let raw = "";
    req.on("data", c => { raw += c; });
    req.on("end", () => {
      if (fake.down) { res.writeHead(503).end(); return; }
      const headers = new Headers(Object.entries(req.headers).map(([k, v]): [string, string] => [k, String(v)]));
      const ok = req.url === CONTACT_LOOKUP_PATH && verifyContactLookup({ rawBody: raw, headers, secret }).ok;
      const body = ok ? contactLookupRequestSchema.safeParse(JSON.parse(raw)) : null;
      if (!body?.success) { res.writeHead(401).end(); return; }
      fake.asked.push(body.data.e164);
      const matches = (fake.people.get(body.data.e164) ?? []).map(p => ({ contactId: p.contactId, name: p.name, company: null,
        url: `http://127.0.0.1:${port}/contacts/${p.contactId}`, ownerEmail: null, doNotCall: p.doNotCall ?? false }));
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ matches }));
    });
  });
  await new Promise<void>((resolve, reject) => { fake.server!.once("error", reject); fake.server!.listen(port, "127.0.0.1", resolve); });
  return { get people() { return fake.people; }, get asked() { return fake.asked; }, set asked(v) { fake.asked = v; },
    get down() { return fake.down; }, set down(v) { fake.down = v; },
    close: () => new Promise<void>(resolve => fake.server!.close(() => resolve())) } as FakeFennec;
}
