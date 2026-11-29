/**
 * Email notification choices: the wire between a product's stored choices and
 * the bell's Email view (`packages/brand/react/Notifications.tsx`), so every
 * product with an in-app feed manages "what reaches me by email" the same way,
 * in the same words, from the same button.
 *
 * **The choices stay in the product** (ports, never tables). Library keeps
 * them per topic in `notification_choices` with its organisation's defaults
 * under them; this file only says how a product hands them to the browser
 * ({@link EmailPreferences}) and how it reads a change back
 * ({@link readEmailChange}). Who a notice goes to, and what "digest" means for
 * a product's own mail, are still the product's.
 *
 * The route a product serves is one GET (its {@link EmailPreferences}) and one
 * PATCH (`{ choices?, inbox?, digest? }`, read by {@link readPreferencesChange}),
 * answered with the new {@link EmailPreferences}. The bell's settings modal
 * (`NotificationSettingsDialog`) draws it. The browser half is
 * `packages/brand/react/use-email-preferences.ts`.
 *
 * Dependency-free on purpose, so a product's route and the brand hook can both
 * import it.
 */

/** When a notice is mailed: at once, in the product's digest, or never. */
export const EMAIL_WHENS = ["now", "digest", "off"] as const;
export type EmailWhen = (typeof EMAIL_WHENS)[number];

export const isEmailWhen = (value: unknown): value is EmailWhen => (EMAIL_WHENS as readonly unknown[]).includes(value);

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
  /** Whether it reaches the in-app feed. Present only where the product lets a person turn that off. */
  inbox?: boolean;
}

/** A choice drawn as one segment: the digest's schedule, say. */
export interface PreferenceOption {
  value: string;
  label: string;
}

/** Everything the Email view needs, as a product's GET answers it. */
export interface EmailPreferences {
  topics: EmailTopic[];
  /** Whether this instance can send email at all. False draws a notice and the settings modal offers no email column. */
  mail: boolean;
  /** The product's full notification settings page, where digest hours and the rest live. */
  settingsHref?: string | null;
  /** How often the digest is sent, where the product sends one: the choice and what it can be. */
  digest?: { value: string; options: PreferenceOption[] } | null;
}

/** A change as a PATCH carries it: topic id to its new choice. */
export type EmailChange = Record<string, EmailWhen>;

/**
 * Reads a PATCH body (`{ choices: { <topic>: <when> } }`) against what this
 * person can choose. Null for anything else: an unknown topic, a choice the
 * topic does not offer, an empty change, or a body that is not that shape.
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

/**
 * A whole change as a PATCH carries it: `{ choices?: { <topic>: <when> }, inbox?: { <topic>: boolean },
 * digest?: <option> }`. The settings modal sends one of the three at a time; a route reads all three.
 */
export interface PreferencesChange {
  email: EmailChange;
  inbox: Record<string, boolean>;
  digest?: string;
}

/**
 * Reads a PATCH body against what this person can choose. Null for anything that is not a choice
 * they have: an unknown topic, a choice its topic does not offer, an inbox switch on a topic without
 * one, a digest the product does not send or an option it does not offer, or nothing at all.
 */
export function readPreferencesChange(body: unknown, prefs: Pick<EmailPreferences, "topics" | "digest">): PreferencesChange | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const { choices, inbox, digest } = body as { choices?: unknown; inbox?: unknown; digest?: unknown };
  const out: PreferencesChange = { email: {}, inbox: {} };
  if (choices !== undefined) {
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
  const empty = Object.keys(out.email).length === 0 && Object.keys(out.inbox).length === 0 && out.digest === undefined;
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
  };
}

/** The topics with a change applied, each changed one now the person's own. What the view draws before the server answers. */
export function applyEmailChange(topics: readonly EmailTopic[], change: EmailChange): EmailTopic[] {
  return topics.map((t) => (t.id in change ? { ...t, email: change[t.id]!, own: true } : t));
}

/** The change that turns every topic off, or null when nothing is mailed already. */
export function allOffChange(topics: readonly Pick<EmailTopic, "id" | "email" | "offers">[]): EmailChange | null {
  const on = topics.filter((t) => t.email !== "off" && t.offers.includes("off"));
  return on.length ? Object.fromEntries(on.map((t) => [t.id, "off" as const])) : null;
}
