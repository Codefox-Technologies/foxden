// Reading Meta's webhook payload.
//
// The shape is `entry[].changes[].value`, with `messages[]`, `statuses[]` and `contacts[]` inside, and Meta adds
// fields over time. So this validates what it needs and ignores everything else, rather than refusing a payload
// that carries something new — a refusal makes Meta retry, and retrying will not make the unknown field go away.
//
// Pure. Every decision about what an inbound payload IS happens here, where it can be driven by a table of real
// payload shapes; the route does transport and the worker does effects.

/** An inbound customer message this product can act on. */
export type WhatsAppMessage = {
  /** Meta's own message id (`wamid.…`), which is the dedupe key and what a status report refers to. */
  wamid: string;
  /** The customer's number, digits only, as Meta sends it. */
  from: string;
  /** The number this arrived at, so a payload for another sender can be refused. */
  phoneNumberId: string;
  /** Seconds since the epoch, as Meta sends it. */
  timestamp: number;
  /** The customer's WhatsApp profile name, when the payload carried one. */
  profileName: string | null;
  /** Plain text. A message Culpeo cannot read (an image, a location) has none and is `unsupported`. */
  text: string | null;
  /** What Meta called it, for the line a staff member reads about a message with no text. */
  type: string;
};

/** A delivery report for something this product sent. */
export type WhatsAppStatus = {
  wamid: string;
  state: "sent" | "delivered" | "read" | "failed";
  timestamp: number;
  /** Meta's error code when the state is `failed`; it is what says whether a resend could work. */
  errorCode: number | null;
};

export type WhatsAppEvent =
  | { kind: "message"; message: WhatsAppMessage }
  | { kind: "status"; status: WhatsAppStatus };

// Meta's ids are long base64 in practice, but the lower bound here is deliberately loose: this id is the dedupe
// key, so a bound that rejected a genuine short id would drop a real customer message and keep dropping it on every
// retry. The shape check is only here to keep prose and injection attempts out of a column that is logged.
const WAMID = /^[A-Za-z0-9_.=-]{4,200}$/;
const DIGITS = /^[0-9]{6,20}$/;
const PHONE_ID = /^[0-9]{5,32}$/;
const TEXT_MAX = 8_000;

const str = (value: unknown, max = 200): string | null =>
  typeof value === "string" && value.length > 0 && value.length <= max ? value : null;

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;

const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

function seconds(value: unknown): number | null {
  const n = typeof value === "string" ? Number(value) : typeof value === "number" ? value : NaN;
  // Bounded rather than merely finite: a timestamp outside any plausible range is a payload this code does not
  // understand, and letting it through would put a 1970 or 2300 date on a message in the inbox.
  return Number.isFinite(n) && n > 1_000_000_000 && n < 10_000_000_000 ? Math.floor(n) : null;
}

/**
 * The text of a message, when Culpeo can read it.
 *
 * Only `text` and the caption of a media message are read. An image, document, audio, location, sticker or contact
 * card carries content this product has no way to show a staff member — attachments arrive over the web widget, not
 * here — so those become `unsupported` with no text, and the customer is told rather than ignored.
 */
function textOf(message: Record<string, unknown>): string | null {
  const type = str(message.type, 40) ?? "";
  if (type === "text") return str(asRecord(message.text)?.body, TEXT_MAX);
  if (type === "button") return str(asRecord(message.button)?.text, TEXT_MAX);
  if (type === "interactive") {
    const interactive = asRecord(message.interactive);
    const reply = asRecord(interactive?.button_reply) ?? asRecord(interactive?.list_reply);
    return str(reply?.title, TEXT_MAX);
  }
  // A caption is the customer's own words about the file, and is worth keeping even though the file is not.
  for (const key of ["image", "video", "document", "audio"]) {
    const caption = str(asRecord(message[key])?.caption, TEXT_MAX);
    if (caption) return caption;
  }
  return null;
}

/**
 * Every event in one webhook payload, in the order Meta sent them.
 *
 * One POST can carry several messages and several statuses, for more than one number. The caller filters by the
 * sender it is connected to; this returns everything it could read and silently drops what it could not, which is
 * what keeps a new Meta field from making a genuine message unreadable.
 */
export function readWhatsAppPayload(body: unknown): WhatsAppEvent[] {
  const envelope = asRecord(body);
  if (!envelope || envelope.object !== "whatsapp_business_account") return [];
  const events: WhatsAppEvent[] = [];

  for (const entry of asArray(envelope.entry)) {
    for (const change of asArray(asRecord(entry)?.changes)) {
      const value = asRecord(asRecord(change)?.value);
      if (!value || value.messaging_product !== "whatsapp") continue;
      const phoneNumberId = str(asRecord(value.metadata)?.phone_number_id, 32);
      if (!phoneNumberId || !PHONE_ID.test(phoneNumberId)) continue;

      // The profile name arrives beside the messages, keyed by the customer's number.
      const names = new Map<string, string>();
      for (const contact of asArray(value.contacts)) {
        const row = asRecord(contact);
        const waId = str(row?.wa_id, 20);
        const name = str(asRecord(row?.profile)?.name, 200);
        if (waId && name) names.set(waId, name);
      }

      for (const raw of asArray(value.messages)) {
        const message = asRecord(raw);
        if (!message) continue;
        const wamid = str(message.id, 200);
        const from = str(message.from, 20);
        const timestamp = seconds(message.timestamp);
        if (!wamid || !WAMID.test(wamid) || !from || !DIGITS.test(from) || timestamp === null) continue;
        events.push({
          kind: "message",
          message: {
            wamid, from, phoneNumberId, timestamp,
            profileName: names.get(from) ?? null,
            text: textOf(message),
            type: str(message.type, 40) ?? "unknown",
          },
        });
      }

      for (const raw of asArray(value.statuses)) {
        const status = asRecord(raw);
        if (!status) continue;
        const wamid = str(status.id, 200);
        const state = str(status.status, 20);
        const timestamp = seconds(status.timestamp);
        if (!wamid || !WAMID.test(wamid) || timestamp === null) continue;
        if (state !== "sent" && state !== "delivered" && state !== "read" && state !== "failed") continue;
        const first = asRecord(asArray(status.errors)[0]);
        const code = typeof first?.code === "number" ? first.code : null;
        events.push({ kind: "status", status: { wamid, state, timestamp, errorCode: code } });
      }
    }
  }
  return events;
}

/** The dedupe key for an event, which is what makes Meta's retries free. */
export function whatsAppDedupeKey(event: WhatsAppEvent): string {
  return event.kind === "message" ? event.message.wamid : `status:${event.status.wamid}:${event.status.state}`;
}

/**
 * What a text-less message becomes in the conversation.
 *
 * Stored as the message body rather than auto-replied to. The conversation then moves exactly as any other
 * inbound one does — the agent sees it and can ask the customer to describe the file in words, and a staff member
 * sees why there is nothing to read. An automatic reply here would be a second answering path nobody asked for.
 */
export function unsupportedMessageBody(type: string): string {
  const known: Record<string, string> = {
    image: "a photo", video: "a video", audio: "a voice message", document: "a document",
    sticker: "a sticker", location: "their location", contacts: "a contact card",
  };
  return `[The customer sent ${known[type] ?? `a ${type} message`} on WhatsApp. Culpeo cannot read it. Ask them to describe it.]`;
}
