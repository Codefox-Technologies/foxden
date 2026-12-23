import type { SendPart, WebhookStep } from "./definition";

/**
 * The contact's Growth id with only the parts the step names. Never consent evidence, a token, an unsubscribe or
 * preferences link, an address it was sent from, a deal's value or anything of Fennec's but its id. Client-safe.
 */

export const WEBHOOK_EVENT = "growth.journey.step_reached";

export interface WebhookContact {
  id: string;
  email: string | null;
  firstName: string | null;
  lastName: string | null;
  company: string | null;
  tags: readonly string[];
  fennecContactId: string | null;
  attributes: Readonly<Record<string, string>>;
}

export function webhookData(
  step: Pick<WebhookStep, "id" | "label" | "send" | "attribute_keys">,
  journey: { id: string; name: string; version: number },
  c: WebhookContact,
): Record<string, unknown> {
  const has = (p: SendPart) => step.send.includes(p);
  const contact: Record<string, unknown> = { id: c.id };
  if (has("email")) contact.email = c.email;
  if (has("name")) {
    contact.first_name = c.firstName;
    contact.last_name = c.lastName;
  }
  if (has("company")) contact.company = c.company;
  if (has("tags")) contact.tags = [...c.tags];
  if (has("fennec_id")) contact.fennec_id = c.fennecContactId;
  if (step.attribute_keys.length) contact.attributes = Object.fromEntries(step.attribute_keys.map((k) => [k, c.attributes[k] ?? null]));
  return { journey: { id: journey.id, name: journey.name, version: journey.version }, step: { id: step.id, label: step.label }, contact };
}

export const SAMPLE_CONTACT: WebhookContact = {
  id: "con_sample000001",
  email: "sam@example.com",
  firstName: "Sam",
  lastName: "Sample",
  company: "Sample Trading",
  tags: ["trade"],
  fennecContactId: "ctc_sample000001",
  attributes: {},
};
