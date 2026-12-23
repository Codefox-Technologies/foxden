import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { sql } from "drizzle-orm";
import { ResendError } from "@codefox/shared/email/resend.ts";
import type { ResendClientLike, ResendMailOptions } from "@codefox/shared/email/transport.ts";
import type { DbOrTx } from "@/lib/db/client";
import { blankDocument, type EmailDocument } from "@/lib/design/document";

/**
 * What the campaign tests share. The stand-in for Resend honours a retry key the way Resend does: a second call
 * with the same key answers with the first message and sends nothing.
 */

export const DOMAIN = "news.larkmoor.test";

/**
 * A passing domain, its default sender and the company's postal address. The domain is an established one, off its
 * slow start; `{ newDomain: true }` puts it on one (`lib/mail/ramp.ts`).
 */
export async function seedSending(db: DbOrTx, opts: { newDomain?: boolean } = {}): Promise<{ senderId: string; domainId: string }> {
  await db.execute(sql`INSERT INTO sending_domains (id, domain, status, checked_at, ramp_off) VALUES ('dom_testdomain0001', ${DOMAIN}, 'passing', now(), ${!opts.newDomain})`);
  await db.execute(sql`INSERT INTO senders (id, domain_id, from_name, from_email, is_default) VALUES ('snd_testsender0001', 'dom_testdomain0001', 'Larkmoor', ${`hello@${DOMAIN}`}, true)`);
  await db.execute(sql`UPDATE instance_settings SET postal_address = '1 Mill Lane, Hebden Bridge, HX7 8AA', org_name = 'Larkmoor Supply Co.'`);
  return { senderId: "snd_testsender0001", domainId: "dom_testdomain0001" };
}

export interface AudienceSpec {
  mailable: number;
  unsubscribed?: number;
  /** Subscribed, and their address on the do-not-mail list (bounced). */
  suppressed?: number;
  /** Pending: no permission on record yet. */
  pending?: number;
  strangers?: number;
  topicId?: string;
  /** The first contact's number, so two audiences do not collide. */
  from?: number;
}

export const contactId = (n: number): string => `con_${String(n).padStart(12, "0")}`;
export const contactEmail = (n: number): string => `p${n}@example.test`;

/**
 * Write an audience on a topic in a few statements. Answers the numbers each kind of contact was given.
 */
export async function seedAudience(db: DbOrTx, spec: AudienceSpec): Promise<Record<"mailable" | "unsubscribed" | "suppressed" | "pending" | "strangers", [number, number]>> {
  const topic = spec.topicId ?? "top_newsletter";
  let at = spec.from ?? 1;
  const ranges = {} as Record<"mailable" | "unsubscribed" | "suppressed" | "pending" | "strangers", [number, number]>;
  for (const kind of ["mailable", "unsubscribed", "suppressed", "pending", "strangers"] as const) {
    const n = (kind === "mailable" ? spec.mailable : spec[kind]) ?? 0;
    ranges[kind] = [at, at + n - 1];
    at += n;
  }
  const all: [number, number] = [spec.from ?? 1, at - 1];
  if (all[1] < all[0]) return ranges;
  await db.execute(sql`
    INSERT INTO contacts (id, email, normalized_email, first_name, last_name, source)
    SELECT 'con_' || lpad(i::text, 12, '0'), 'p' || i || '@example.test', 'p' || i || '@example.test', 'Person', 'Number ' || i, 'added'
    FROM generate_series(${all[0]}::int, ${all[1]}::int) i`);
  const subscribe = async ([a, b]: [number, number], kind: string) => {
    if (b < a) return;
    await db.execute(sql`
      INSERT INTO consent_events (id, contact_id, topic_id, kind, basis, source)
      SELECT 'cev_' || lpad(i::text, 12, '0') || ${kind.slice(0, 1)}, 'con_' || lpad(i::text, 12, '0'), ${topic}, ${kind}, 'consent', 'import'
      FROM generate_series(${a}::int, ${b}::int) i`);
    await db.execute(sql`
      INSERT INTO subscriptions (contact_id, topic_id, state, basis, event_id, since)
      SELECT 'con_' || lpad(i::text, 12, '0'), ${topic}, ${kind}, 'consent', 'cev_' || lpad(i::text, 12, '0') || ${kind.slice(0, 1)}, now()
      FROM generate_series(${a}::int, ${b}::int) i`);
  };
  await subscribe(ranges.mailable, "subscribed");
  await subscribe(ranges.unsubscribed, "unsubscribed");
  await subscribe(ranges.suppressed, "subscribed");
  await subscribe(ranges.pending, "pending");
  const [sa, sb] = ranges.suppressed;
  if (sb >= sa) {
    await db.execute(sql`
      INSERT INTO suppressions (normalized_email, reason, source)
      SELECT 'p' || i || '@example.test', 'bounced', 'provider' FROM generate_series(${sa}::int, ${sb}::int) i`);
  }
  return ranges;
}

export function passingDocument(words = "Hello"): EmailDocument {
  const doc = blankDocument();
  return {
    ...doc,
    settings: { ...doc.settings, preheader: "What is new at the mill this month." },
    blocks: [
      { type: "heading", id: "head01", align: "left", level: 1, content: [{ type: "text", text: `${words} from the mill` }] },
      {
        type: "text",
        id: "text01",
        align: "left",
        content: {
          type: "doc",
          content: [
            { type: "paragraph", content: [{ type: "text", text: "Dear " }, { type: "mergeField", attrs: { field: "first_name", fallback: "friend" } }, { type: "text", text: ", the new season's wool is in." }] },
          ],
        },
      },
      { type: "button", id: "butn01", label: "See the new wool", href: "https://larkmoor.test/wool", align: "left" },
    ],
  } as EmailDocument;
}

export interface ProviderCall {
  at: number;
  to: string;
  from?: string;
  replyTo?: string[];
  subject: string;
  key: string | null;
  tags: Record<string, string>;
  headers: Record<string, string>;
  text: string;
  html: string;
  answer: { id: string } | { status: number };
  /** True when this call delivered a message (a first call with its key that was not refused). */
  delivered: boolean;
}

export type Script = (call: { to: string; key: string | null; n: number }) => { status: number; name: string; message: string } | null;

export class FakeResend {
  calls: ProviderCall[] = [];
  private byKey = new Map<string, string>();
  private seq = 0;
  script: Script = () => null;
  keepHtml = true;
  /** Run as each call arrives, before it is answered: a report that comes back early, a reader who leaves mid-send. */
  onCall: ((call: { to: string; key: string | null; tags: Record<string, string>; n: number }) => Promise<void>) | null = null;

  async handle(payload: Omit<ResendMailOptions, "byPerson">, key: string | null): Promise<{ status: number; body: Record<string, unknown> }> {
    const to = Array.isArray(payload.to) ? payload.to[0]! : payload.to;
    const tags = Object.fromEntries((payload.tags ?? []).map((t) => [t.name, t.value]));
    const base = { at: Date.now(), to, from: payload.from, replyTo: payload.reply_to, subject: payload.subject, key, tags, headers: payload.headers ?? {}, text: payload.text ?? "", html: this.keepHtml ? (payload.html ?? "") : "" };
    if (this.onCall) await this.onCall({ to, key, tags, n: this.calls.length + 1 });
    const refusal = this.script({ to, key, n: this.calls.length + 1 });
    if (refusal) {
      this.calls.push({ ...base, answer: { status: refusal.status }, delivered: false });
      return { status: refusal.status, body: { statusCode: refusal.status, name: refusal.name, message: refusal.message } };
    }
    const known = key ? this.byKey.get(key) : undefined;
    if (known) {
      this.calls.push({ ...base, answer: { id: known }, delivered: false });
      return { status: 200, body: { id: known } };
    }
    const id = `msg_${String(++this.seq).padStart(8, "0")}`;
    if (key) this.byKey.set(key, id);
    this.calls.push({ ...base, answer: { id }, delivered: true });
    return { status: 200, body: { id } };
  }

  /** The client `setResendFactoryForTests` takes: a refusal throws the `ResendError` the real driver throws. */
  client(): (apiKey: string) => ResendClientLike {
    return () => ({
      emails: {
        send: async (payload, options) => {
          const { byPerson: _byPerson, ...email } = payload;
          const answer = await this.handle(email, options?.idempotencyKey ?? null);
          if (answer.status !== 200) {
            const body = JSON.stringify(answer.body);
            throw new ResendError(`resend answered ${answer.status}: ${body}`, answer.status, body);
          }
          return { data: { id: String(answer.body.id) }, error: null };
        },
      },
    });
  }

  delivered(): ProviderCall[] {
    return this.calls.filter((c) => c.delivered);
  }

  reset(): void {
    this.calls = [];
    this.byKey.clear();
    this.seq = 0;
    this.script = () => null;
    this.onCall = null;
  }
}

/**
 * The stand-in as an HTTP server, for a worker in its own process. `hold` decides per call to take the message and
 * then never answer, so a worker can be killed between the provider taking a message and the row saying so.
 */
export async function fakeResendServer(fake: FakeResend): Promise<{ url: string; server: Server; holdNext: (n: number) => Promise<void>; release: () => void }> {
  let holdAt: { n: number; reached: () => void } | null = null;
  const held: Array<() => void> = [];
  const server = createServer(async (req: IncomingMessage, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    if (req.method !== "POST" || !req.url?.endsWith("/emails")) {
      res.writeHead(404).end();
      return;
    }
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Omit<ResendMailOptions, "byPerson">;
    const key = (req.headers["idempotency-key"] as string | undefined) ?? null;
    const answer = await fake.handle(body, key);
    if (holdAt && fake.delivered().length >= holdAt.n && answer.status === 200) {
      const reached = holdAt.reached;
      holdAt = null;
      held.push(() => res.destroy());
      reached();
      return;
    }
    res.writeHead(answer.status, { "content-type": "application/json" }).end(JSON.stringify(answer.body));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    server,
    holdNext: (n) => new Promise<void>((reached) => (holdAt = { n, reached })),
    release: () => {
      for (const drop of held.splice(0)) drop();
    },
  };
}
