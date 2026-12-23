import { HEAD } from "@/lib/brand/head";
import { postHeaders } from "@/lib/destinations/messages";
import { CATALOGUE, EVENT_TYPES, EXAMPLE_CONTACT, wordsOf, type EventType } from "./catalogue";
import { eventBody } from "./emit";

/**
 * What the n8n node and the Zapier kit know of the catalogue. `scripts/gen-n8n-events.ts` writes it into their
 * folders: run it after a catalogue change. Neither package imports this file.
 */

export const EXAMPLE_BASE = "https://growth.example.com";
/** Made up, for the examples. */
const EXAMPLE_POST = { id: "dpo_8Hc2mQ4kZp7tR1vX", at: "2026-12-07T11:40:12.418Z" };
/** A made-up signing secret and moment, for the recorded posts (never a destination's). */
export const RECORDED_SECRET = "growth-recorded-secret-0123456789abcdef";
export const RECORDED_AT = new Date("2026-12-07T11:40:12.000Z");

export interface KitEvent {
  type: EventType;
  version: number;
  label: string;
  description: string;
  group: string;
  kinds: "all" | "webhook";
  person: "yes" | "id" | "no";
  subject: string[];
  data: string[];
  /** With a made-up person and ids. */
  example: Record<string, unknown>;
}

export function exampleBody(type: EventType): Record<string, unknown> {
  const e = CATALOGUE[type];
  const { body } = eventBody(type, { subject: e.example.subject as never, data: e.example.data as never, contact: { id: EXAMPLE_CONTACT.id, email: EXAMPLE_CONTACT.email, fennecId: null } }, true, EXAMPLE_BASE);
  return { id: EXAMPLE_POST.id, type, product: "growth", at: EXAMPLE_POST.at, ...body };
}

export function kitEvents(): KitEvent[] {
  return EVENT_TYPES.map((type) => {
    const e = CATALOGUE[type];
    return {
      type,
      version: e.v,
      label: wordsOf(type).label,
      description: wordsOf(type).about,
      group: e.group,
      kinds: e.kinds,
      person: e.person,
      subject: Object.keys(e.subject),
      data: Object.keys(e.data),
      example: exampleBody(type),
    };
  });
}

export function recordedPosts(): Array<{ type: EventType; rawBody: string; headers: Record<string, string> }> {
  return EVENT_TYPES.map((type) => {
    const body = exampleBody(type);
    const rawBody = JSON.stringify(body);
    const headers = postHeaders("webhook", rawBody, { id: String(body.id), type }, RECORDED_SECRET, RECORDED_AT);
    return { type, rawBody, headers };
  });
}

/** The parts every post has, by the key Zapier's Catch Hook gives them (a nested key's parts joined by `__`). */
const zapierKey = (key: string) => key.replace(/\./g, "__");

export function zapierFields(): Array<{ type: EventType; label: string; fields: Array<{ key: string; zapier: string }> }> {
  return EVENT_TYPES.map((type) => {
    const e = CATALOGUE[type];
    const contact = e.person === "yes" ? ["contact.id", "contact.fennec_id", "contact.email"] : e.person === "id" ? ["contact.id"] : [];
    const keys = ["id", "type", "at", "v", "test", ...contact, ...Object.keys(e.subject).map((k) => `subject.${k}`), ...Object.keys(e.data).map((k) => `data.${k}`), "link"];
    return { type, label: wordsOf(type).label, fields: keys.map((key) => ({ key, zapier: zapierKey(key) })) };
  });
}

const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

export function kitFiles(): Record<string, string> {
  const events = json(kitEvents());
  return {
    "tools/n8n-growth/nodes/GrowthTrigger/events.json": events,
    "tools/n8n-growth/test/posts.json": json({ secret: RECORDED_SECRET, at: RECORDED_AT.toISOString(), posts: recordedPosts() }),
    "tools/zapier-growth/app/events.json": events,
    "tools/zapier-growth/kit/fields.json": json(zapierFields()),
    "tools/zapier-growth/kit/check-signature.js": ZAPIER_CODE_STEP,
  };
}

/**
 * The Code by Zapier step that checks a post's signature after a Catch Raw Hook. Its Input Data: `raw_body`,
 * `timestamp` and `signature` from the hook's headers, and `secret`, the destination's signing secret, which is never
 * written out. A post that does not check stops the Zap.
 */
export const ZAPIER_CODE_STEP = `// Code by Zapier, JavaScript: checks that a post came from ${HEAD.name} before the Zap uses it.
// Input Data: raw_body (the Catch Raw Hook's Raw Body), timestamp (its Headers Http X Codefox Timestamp), signature
// (its Headers Http X Codefox Signature), secret (the destination's signing secret, shown once when it was added).
const crypto = require("crypto");
if (!inputData.secret) throw new Error("The secret is empty: give the Code step the destination's signing secret as its secret. The Zap stopped.");
const at = String(inputData.timestamp || "");
const raw = String(inputData.raw_body || "");
const fresh = /^\\d+$/.test(at) && Math.abs(Date.now() / 1000 - Number(at)) <= 300;
const want = "sha256=" + crypto.createHmac("sha256", String(inputData.secret)).update(at + "." + raw).digest("hex");
const got = String(inputData.signature || "");
if (!fresh || got.length !== want.length || !crypto.timingSafeEqual(Buffer.from(got), Buffer.from(want))) {
  throw new Error("Not a post from ${HEAD.name}: its signature does not match, or it is more than five minutes old. The Zap stopped.");
}
output = { verified: true, ...JSON.parse(raw) };
`;
