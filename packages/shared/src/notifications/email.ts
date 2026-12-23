/**
 * How a product hands its email choices to the bell's Email view and reads a change back. The choices stay in the
 * product, and so does who a notice goes to. The route is one GET ({@link EmailPreferences}) and one PATCH ({@link
 * readPreferencesChange}). Dependency-free: the brand hook imports it too.
 */

/** When a notice is mailed: at once, in the product's digest, or never. */
export const EMAIL_WHENS = ["now", "digest", "off"] as const;
export type EmailWhen = (typeof EMAIL_WHENS)[number];

export const isEmailWhen = (value: unknown): value is EmailWhen => (EMAIL_WHENS as readonly unknown[]).includes(value);

/**
 * `?notification-settings` opens the bell's own settings on any page: the way in from a mail while a product runs
 * alone.
 */
export const OPEN_NOTIFICATION_SETTINGS = "notification-settings";

/** On and off, as a `NoticeExtra`'s two options. */
export const ON_OFF: PreferenceOption[] = [{ value: "on", label: "On" }, { value: "off", label: "Off" }];

/** One topic a person can choose for, as the Email view draws it. */
export interface EmailTopic {
  /** The product's own topic id (Library's `mention`, `reply`, ...). */
  id: string;
  /** What it is, in the product's words: "Mentions". */
  label: string;
  /** One line saying when it happens: "Someone @mentions you." */
  hint?: string;
  /** What reaches the person today. */
  email: EmailWhen;
  /** The choices this topic offers, in order. A product without a digest offers `["now", "off"]`. */
  offers: readonly EmailWhen[];
  /** Whether this is the person's own choice, or a default (their organisation's or the product's). */
  own: boolean;
  /** The email choice it starts with, the product's or the organisation's: what "Bell and email" puts back (`./levels.ts`). */
  standard?: EmailWhen;
  /** Whether it reaches the in-app feed. Present only where the product lets a person turn that off. */
  inbox?: boolean;
}

/** A choice drawn as one segment: the digest's schedule, say. */
export interface PreferenceOption {
  value: string;
  label: string;
}

/**
 * One more choice about being told, beside the topics. Always a pick from a short list, so every screen can draw
 * it.
 */
export interface NoticeExtra {
  id: string;
  label: string;
  hint?: string;
  value: string;
  options: PreferenceOption[];
}

/** A product's GET answers it. */
export interface EmailPreferences {
  topics: EmailTopic[];
  /** Whether this instance can send email at all. False draws a notice and the settings modal offers no email column. */
  mail: boolean;
  /** The product's full notification settings page, where digest hours and the rest live. */
  settingsHref?: string | null;
  /** How often the digest is sent, where the product sends one: the choice and what it can be. */
  digest?: { value: string; options: PreferenceOption[] } | null;
  /** The product's other choices about being told, where it has any. */
  extras?: NoticeExtra[];
}

/** A change as a PATCH carries it: topic id to its new choice. */
export type EmailChange = Record<string, EmailWhen>;

/**
 * Reads `{ choices: { <topic>: <when> } }`. Null for an unknown topic, a choice it does not offer, an empty
 * change, or another shape.
 */
export function readEmailChange(body: unknown, topics: readonly Pick<EmailTopic, "id" | "offers">[]): EmailChange | null {
  if (!body || typeof body !== "object") return null;
  const choices = (body as { choices?: unknown }).choices;
  if (!choices || typeof choices !== "object" || Array.isArray(choices)) return null;
  const entries = Object.entries(choices as Record<string, unknown>);
  if (entries.length === 0) return null;
  const out: EmailChange = {};
  for (const [id, when] of entries) {
    const topic = topics.find((t) => t.id === id);
    if (!topic || !isEmailWhen(when) || !topic.offers.includes(when)) return null;
    out[id] = when;
  }
  return out;
}

/** `{ choices?, inbox?, digest?, extras? }`. A screen sends one at a time; a route reads them all. */
export interface PreferencesChange {
  email: EmailChange;
  inbox: Record<string, boolean>;
  digest?: string;
  extras?: Record<string, string>;
}

/** Null for anything that is not a choice this person has, or nothing at all. */
export function readPreferencesChange(body: unknown, prefs: Pick<EmailPreferences, "topics" | "digest" | "extras">): PreferencesChange | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const { choices, inbox, digest, extras } = body as { choices?: unknown; inbox?: unknown; digest?: unknown; extras?: unknown };
  const out: PreferencesChange = { email: {}, inbox: {} };
  // Admin's merged inbox sends a product both halves, one of them empty: an empty half changes nothing.
  if (choices !== undefined && !(choices && typeof choices === "object" && Object.keys(choices).length === 0)) {
    const email = readEmailChange({ choices }, prefs.topics);
    if (!email) return null;
    out.email = email;
  }
  if (inbox !== undefined) {
    if (!inbox || typeof inbox !== "object" || Array.isArray(inbox)) return null;
    for (const [id, on] of Object.entries(inbox as Record<string, unknown>)) {
      const topic = prefs.topics.find((t) => t.id === id);
      if (!topic || topic.inbox === undefined || typeof on !== "boolean") return null;
      out.inbox[id] = on;
    }
  }
  if (digest !== undefined) {
    if (typeof digest !== "string" || !prefs.digest?.options.some((o) => o.value === digest)) return null;
    out.digest = digest;
  }
  if (extras !== undefined) {
    if (!extras || typeof extras !== "object" || Array.isArray(extras)) return null;
    for (const [id, value] of Object.entries(extras as Record<string, unknown>)) {
      if (!prefs.extras?.find((e) => e.id === id)?.options.some((o) => o.value === value)) return null;
      out.extras = { ...out.extras, [id]: value as string };
    }
  }
  const empty = Object.keys(out.email).length === 0 && Object.keys(out.inbox).length === 0 && out.digest === undefined && out.extras === undefined;
  return empty ? null : out;
}

/** The preferences with a whole change applied: what the modal draws before the server answers. */
export function applyPreferencesChange(prefs: EmailPreferences, change: Partial<PreferencesChange>): EmailPreferences {
  const email = change.email ?? {};
  const inbox = change.inbox ?? {};
  return {
    ...prefs,
    topics: prefs.topics.map((t) =>
      t.id in email || t.id in inbox
        ? { ...t, ...(t.id in email ? { email: email[t.id]! } : {}), ...(t.id in inbox ? { inbox: inbox[t.id]! } : {}), own: true }
        : t,
    ),
    digest: change.digest !== undefined && prefs.digest ? { ...prefs.digest, value: change.digest } : prefs.digest,
    ...(prefs.extras ? { extras: prefs.extras.map((e) => ({ ...e, value: change.extras?.[e.id] ?? e.value })) } : {}),
  };
}

/** The change that turns every topic off, or null when nothing is mailed already. */
export function allOffChange(topics: readonly Pick<EmailTopic, "id" | "email" | "offers">[]): EmailChange | null {
  const on = topics.filter((t) => t.email !== "off" && t.offers.includes("off"));
  return on.length ? Object.fromEntries(on.map((t) => [t.id, "off" as const])) : null;
}
