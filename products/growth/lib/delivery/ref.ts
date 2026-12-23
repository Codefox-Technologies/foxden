import { linkTokens } from "@/lib/links/secrets";

/**
 * `<kind>.<id>.<id>.<signature>`, on every message a mail server carries, so a report that quotes it finds its
 * message. `c` a campaign's message (the campaign and the contact), `t` a test, `f` a sign-up's confirmation.
 */
const signer = linkTokens("growth/mail-ref");

export type RefKind = "c" | "t" | "f";

export interface MailRef {
  kind: RefKind;
  a: string;
  b: string;
}

const ID = /^[A-Za-z0-9_-]{1,64}$/;

/** Null when it is none of the three kinds. */
export function refFor(tags: Record<string, string>): MailRef | null {
  if (tags.campaign_id && tags.contact_id) return { kind: "c", a: tags.campaign_id, b: tags.contact_id };
  if (tags.test_send_id) return { kind: "t", a: tags.test_send_id, b: "x" };
  if (tags.form_signup_id) return { kind: "f", a: tags.form_signup_id, b: "x" };
  return null;
}

export function mintRef(ref: MailRef): string {
  return `${ref.kind}.${ref.a}.${ref.b}.${signer.mint([ref.kind, ref.a, ref.b])}`;
}

/** Null when its signature does not hold. */
export function readRef(raw: string | null | undefined): MailRef | null {
  if (!raw) return null;
  const text = raw.trim().replace(/^<|>$/g, "").split("@")[0]!;
  const parts = text.split(".");
  if (parts.length !== 4) return null;
  const [kind, a, b, sig] = parts as [string, string, string, string];
  if ((kind !== "c" && kind !== "t" && kind !== "f") || !ID.test(a) || !ID.test(b)) return null;
  return signer.verify([kind, a, b], sig) ? { kind, a, b } : null;
}

export function tagsOfRef(ref: MailRef): Record<string, string> {
  const base = { app: "growth" };
  if (ref.kind === "c") return { ...base, email_type: "campaign", campaign_id: ref.a, contact_id: ref.b };
  if (ref.kind === "t") return { ...base, test_send_id: ref.a };
  return { ...base, email_type: "form_confirm", form_signup_id: ref.a };
}

export function messageIdFor(ref: string, from: string): string {
  const domain = /@([^>\s]+)>?\s*$/.exec(from)?.[1]?.toLowerCase() ?? "growth.invalid";
  return `<${ref}@${domain}>`;
}
