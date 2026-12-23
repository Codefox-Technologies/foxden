/**
 * Nothing here quotes a page's text: a notice names a page by its title, and a credential by its kind and
 * line, never its value.
 */

/** Where a mail's "change what you get" leads: Admin's page, or the bell's settings here (`app/(app)/settings/notifications`). */
export const NOTIFICATION_SETTINGS_HREF = "/settings/notifications";

export const WAITING_EVERY_WORDS = { daily: "Every day", weekly: "Every Monday", off: "Off" } as const;

/** The most days an admin may set before a waiting item is marked as waiting long (0082's check). */
export const MAX_OVERDUE_DAYS = 365;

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

/** A watched page's entry: "Cal and Claude for Bea changed Q4 pricing plan". It folds into one until it is read (its group key), so the newest version's writers stand. */
export function watchChangedTitle(writers: readonly string[], title: string, added: boolean): string {
  return `${namesWords(writers)} ${added ? "added" : "changed"} ${title}`;
}

export const watchThreadTitle = (who: string, title: string) => `${who} started a thread on ${title}`;

export const shareTitle = (sharer: string, title: string) => `${sharer} shared ${title} with you`;

export const clashOpenedTitle = (title: string) => `Your edits to ${title} clash with a new version`;
export const CLASH_OPENED_BODY = "Open the page to choose what to keep. It cannot save a version until you do.";
export const clashUnsavedTitle = (title: string) => `${title} could not save a version: it has a clash to resolve`;
export const CLASH_UNSAVED_BODY = "Someone's edits clash with a new version. Open the page to choose what to keep.";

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
