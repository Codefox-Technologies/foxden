/**
 * The words of Library's notices (design §9): each topic as Settings names it, and
 * the sentences the fan-outs write. Plain en-GB, short, saying what happened rather than how it works.
 * Nothing here quotes a page's text: a notice names a page by its title, and a credential by its kind and
 * line, never its value.
 */
import type { EmailWhen, Topic } from "./topics";

/** How often an open page reads the inbox again (components/notifications/useInbox.ts), which the Inbox's scope line says. */
export const INBOX_POLL_MS = 30_000;

/** Where the whole of a person's notification settings live: digest hours, watching, the inbox column. */
export const NOTIFICATION_SETTINGS_HREF = "/settings/notifications";

/** Each topic on Settings, Notifications, in the order it is drawn. */
export const TOPIC_WORDS: Record<Topic, { label: string; hint: string }> = {
  mention: { label: "Mentions", hint: "Someone @mentions you." },
  reply: { label: "Replies", hint: "A reply in a thread you are in." },
  proposal: { label: "Suggestions", hint: "A suggestion waiting for your review, and what happened to yours." },
  watch: { label: "Pages you watch", hint: "Changes and new threads on what you watch, one entry per page per digest." },
  clash: { label: "Clashes", hint: "Your unsaved edits clash with a new version, or a page you edit could not save." },
  share: { label: "Shared with you", hint: "A colleague shares a page with you, or adds you to a space." },
  credential: { label: "Credentials found", hint: "A version you wrote, or one in a space you manage, holds what looks like a password or key." },
  room: { label: "Room activity", hint: "Someone opens a room you own, reads it, asks a question, or asks to be let in." },
};

export const EMAIL_WORDS: Record<EmailWhen, string> = { now: "At once", digest: "In the digest", off: "Off" };

export const DIGEST_WORDS = { daily: "Every day", weekdays: "Weekdays only", off: "Off" } as const;

/** How often the summary of what waits for you comes (0082; lib/waiting/summary.ts). */
export const WAITING_EVERY_WORDS = { daily: "Every day", weekly: "Every Monday", off: "Off" } as const;

/** The most days an admin may set before a waiting item is marked as waiting long (0082's check). */
export const MAX_OVERDUE_DAYS = 365;

/** An hour of the day as a clock reads it: 8 is "08:00". */
export const hourWords = (hour: number) => `${String(hour).padStart(2, "0")}:00`;

/** "Ada", "Ada and Cal", "Ada, Cal and Bea", "Ada, Cal and 3 others". */
export function namesWords(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? "Someone";
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  if (names.length === 3) return `${names[0]}, ${names[1]} and ${names[2]}`;
  return `${names[0]}, ${names[1]} and ${names.length - 2} others`;
}

/** Who wrote a version, as a watcher reads it: a person, an agent by its name, or "Claude for Bea" for a person's AI. */
export function writerWords(name: string, viaAi: boolean): string {
  return viaAi ? `Claude for ${name}` : name;
}

/** A watched page's entry: "Cal and Claude for Bea changed Q4 pricing plan, 3 versions". */
export function watchChangedTitle(writers: readonly string[], title: string, versions: number, added: boolean): string {
  const verb = added && versions === 1 ? "added" : "changed";
  return `${namesWords(writers)} ${verb} ${title}${versions > 1 ? `, ${versions} versions` : ""}`;
}

export const watchThreadTitle = (who: string, title: string) => `${who} started a thread on ${title}`;

export const shareTitle = (sharer: string, title: string) => `${sharer} shared ${title} with you`;

export const clashOpenedTitle = (title: string) => `Your edits to ${title} clash with a new version`;
export const CLASH_OPENED_BODY = "Open the page to choose what to keep. It cannot save a version until you do.";
export const clashUnsavedTitle = (title: string) => `${title} could not save a version: it has a clash to resolve`;
export const CLASH_UNSAVED_BODY = "Someone's edits clash with a new version. Open the page to choose what to keep.";

/** What a credential looks like, in a reader's words (its kind as `findCredentials` names it). */
const CREDENTIAL_KINDS: Record<string, string> = {
  "private-key": "a private key",
  "aws-access-key-id": "an AWS key",
  "aws-secret-key": "an AWS secret",
  "github-token": "a GitHub token",
  "gitlab-token": "a GitLab token",
  "slack-token": "a Slack token",
  "slack-webhook": "a Slack webhook",
  "stripe-key": "a Stripe key",
  "anthropic-key": "an Anthropic key",
  "openai-key": "an OpenAI key",
  "google-api-key": "a Google API key",
  "sendgrid-key": "a SendGrid key",
  "npm-token": "an npm token",
  "resend-key": "a Resend key",
  "jwt": "a token",
  "bearer-token": "a token",
  "url-password": "a password in a link",
  "password-assignment": "a password",
};

export const credentialTitle = (title: string) => `${title} holds what looks like a credential`;

/** Where, never what: "Version 7, line 12: a GitHub token." Up to five places, then how many more. */
export function credentialBody(version: number, hits: ReadonlyArray<{ kind: string; line: number }>): string {
  const places = hits.slice(0, 5).map((h) => `line ${h.line}: ${CREDENTIAL_KINDS[h.kind] ?? "a secret"}`);
  const more = hits.length > 5 ? `, and ${hits.length - 5} more` : "";
  return `Version ${version}, ${places.join("; ")}${more}. It cannot be shared, put in a room or exported until the value is removed or a manager releases it.`;
}
