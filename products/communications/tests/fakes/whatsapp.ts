import { createHmac } from "node:crypto";
import { GRAPH_API } from "@/lib/whatsapp/graph";

// A fake WhatsApp Cloud API and webhook sender.
//
// Not an HTTP server, unlike the Slack fake: nothing in this product's WhatsApp path needs a real socket (there is
// no browser test that reaches Meta through the app server), so this is a `fetch` stand-in matched on the Graph
// URL. That keeps the tests fast and makes "what did Meta receive" a plain array rather than a parsed request log.

export const FAKE_PHONE_NUMBER_ID = "15550001111";
export const FAKE_WABA_ID = "99887766554433";
export const FAKE_ACCESS_TOKEN = "EAAG-fake-system-user-token";
export const FAKE_APP_SECRET = "a-fake-meta-app-secret-32-chars-x";
export const FAKE_VERIFY_TOKEN = "a-fake-verify-token";
export const FAKE_DISPLAY_NUMBER = "+1 555 000 1111";

export type SentMessage = { to: string; body: string; wamid: string };
export type ReadReceipt = { wamid: string };
/** A queued answer for the next call to a path fragment: an error body, or a transport failure. */
export type FakeAnswer = { error: { code: number; message?: string }; status?: number } | { throws: "timeout" | "network" };

export type FakeWhatsApp = {
  sent: SentMessage[];
  reads: ReadReceipt[];
  /** Every Graph call, for asserting the token travelled in the header and never the URL. */
  calls: { url: string; method: string; authorization: string | null; body: unknown }[];
  /** Queue answers for the next calls whose URL contains `match`; used up, it answers normally again. */
  reply(match: string, ...answers: FakeAnswer[]): void;
  /** Meta's webhook POST body for an inbound text message. */
  inboundText(input: { from: string; text: string; wamid?: string; name?: string | null; at?: number }): Record<string, unknown>;
  /** Meta's webhook POST body for a message this product cannot read. */
  inboundMedia(input: { from: string; type?: string; caption?: string | null; wamid?: string; at?: number }): Record<string, unknown>;
  /** Meta's webhook POST body for a delivery report. */
  statusFor(input: { wamid: string; state: "sent" | "delivered" | "read" | "failed"; errorCode?: number; at?: number }): Record<string, unknown>;
  /** The `X-Hub-Signature-256` value Meta would send for this body. */
  signature(body: string, secret?: string): string;
  fetch: typeof fetch;
  reset(): void;
};

let wamidCounter = 0;

export function startFakeWhatsApp(): FakeWhatsApp {
  const sent: SentMessage[] = [];
  const reads: ReadReceipt[] = [];
  const calls: FakeWhatsApp["calls"] = [];
  const queued = new Map<string, FakeAnswer[]>();

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

  const envelope = (value: Record<string, unknown>) => ({
    object: "whatsapp_business_account",
    entry: [{
      id: FAKE_WABA_ID,
      changes: [{
        field: "messages",
        value: {
          messaging_product: "whatsapp",
          metadata: { display_phone_number: FAKE_DISPLAY_NUMBER, phone_number_id: FAKE_PHONE_NUMBER_ID },
          ...value,
        },
      }],
    }],
  });

  const fake: FakeWhatsApp = {
    sent,
    reads,
    calls,

    reply(match, ...answers) {
      queued.set(match, [...(queued.get(match) ?? []), ...answers]);
    },

    inboundText({ from, text, wamid, name = "Sam Lee", at }) {
      return envelope({
        ...(name ? { contacts: [{ wa_id: from, profile: { name } }] } : {}),
        messages: [{
          id: wamid ?? `wamid.IN${++wamidCounter}`,
          from,
          timestamp: String(at ?? Math.floor(Date.now() / 1000)),
          type: "text",
          text: { body: text },
        }],
      });
    },

    inboundMedia({ from, type = "image", caption = null, wamid, at }) {
      return envelope({
        contacts: [{ wa_id: from, profile: { name: "Sam Lee" } }],
        messages: [{
          id: wamid ?? `wamid.MED${++wamidCounter}`,
          from,
          timestamp: String(at ?? Math.floor(Date.now() / 1000)),
          type,
          [type]: { id: "media-1", ...(caption ? { caption } : {}) },
        }],
      });
    },

    statusFor({ wamid, state, errorCode, at }) {
      return envelope({
        statuses: [{
          id: wamid,
          status: state,
          timestamp: String(at ?? Math.floor(Date.now() / 1000)),
          recipient_id: "447700900123",
          ...(errorCode ? { errors: [{ code: errorCode, title: "fake" }] } : {}),
        }],
      });
    },

    signature(body, secret = FAKE_APP_SECRET) {
      return `sha256=${createHmac("sha256", secret).update(Buffer.from(body)).digest("hex")}`;
    },

    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (!url.startsWith(GRAPH_API)) throw new Error(`fake WhatsApp got an unexpected URL: ${url}`);
      const method = init?.method ?? "GET";
      const headers = new Headers(init?.headers);
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
      calls.push({ url, method, authorization: headers.get("authorization"), body });

      for (const [match, answers] of queued) {
        if (url.includes(match) && answers.length) {
          const answer = answers.shift()!;
          if (!answers.length) queued.delete(match);
          if ("throws" in answer) {
            const error = new Error(answer.throws);
            error.name = answer.throws === "timeout" ? "TimeoutError" : "TypeError";
            throw error;
          }
          return json({ error: { code: answer.error.code, message: answer.error.message ?? "fake", type: "OAuthException" } }, answer.status ?? 400);
        }
      }

      // An unknown or wrong token is refused the way Meta refuses it, so the connect screen's own checks are real.
      if (headers.get("authorization") !== `Bearer ${FAKE_ACCESS_TOKEN}`) {
        return json({ error: { code: 190, message: "Invalid OAuth access token", type: "OAuthException" } }, 401);
      }

      if (method === "GET") {
        if (!url.includes(FAKE_PHONE_NUMBER_ID)) {
          return json({ error: { code: 100, message: "Unsupported get request", type: "GraphMethodException" } }, 400);
        }
        return json({ id: FAKE_PHONE_NUMBER_ID, display_phone_number: FAKE_DISPLAY_NUMBER, verified_name: "Example Team" });
      }

      if (body?.status === "read") {
        reads.push({ wamid: String(body.message_id) });
        return json({ messaging_product: "whatsapp", success: true });
      }

      const to = String(body?.to ?? "");
      const text = (body?.text as Record<string, unknown> | undefined)?.body;
      const wamid = `wamid.OUT${++wamidCounter}`;
      sent.push({ to, body: String(text ?? ""), wamid });
      return json({
        messaging_product: "whatsapp",
        contacts: [{ input: to, wa_id: to }],
        messages: [{ id: wamid, message_status: "accepted" }],
      });
    }) as unknown as typeof fetch,

    reset() {
      sent.length = 0;
      reads.length = 0;
      calls.length = 0;
      queued.clear();
    },
  };

  return fake;
}
