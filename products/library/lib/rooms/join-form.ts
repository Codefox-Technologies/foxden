/**
 * What a visitor's join form says of a field it cannot take, before anything is sent (components/rooms/JoinStep.tsx):
 * in the room's own words under the field, never the browser's bubble. The server asks again (the join actions), so
 * this only saves a round trip and says it in place.
 */
export interface JoinFields {
  name: string;
  email: string;
}

export const JOIN_WORDS = {
  name: "Enter your name.",
  email: "Enter your email address.",
  emailShape: "That does not look like an email address. Check it and try again.",
  workEmail: "Enter your work email address.",
  code: "Enter the six digits from the email.",
} as const;

const looksLikeAddress = (v: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);

/** Each field's refusal, or none: `work` asks for a work address by name (a company-domain room). */
export function joinErrors(fields: JoinFields, opts: { work?: boolean } = {}): Partial<Record<keyof JoinFields, string>> {
  const out: Partial<Record<keyof JoinFields, string>> = {};
  if (!fields.name.trim()) out.name = JOIN_WORDS.name;
  const email = fields.email.trim();
  if (!email) out.email = opts.work ? JOIN_WORDS.workEmail : JOIN_WORDS.email;
  else if (!looksLikeAddress(email)) out.email = JOIN_WORDS.emailShape;
  return out;
}

/** The code's refusal, or null: six digits, a space between them allowed. */
export const codeError = (code: string): string | null => (/^\d{6}$/.test(code.replace(/\s+/g, "")) ? null : JOIN_WORDS.code);
