import { AppError } from "@/lib/errors";

// Every remaining word the visitor sees, with its default and the longest override allowed: labels 40, lines 160,
// paragraphs 300. The attribution footer and the sentences the server writes into errors are not here by design.
// The launcher's six travel to the page in the status document's launcher payload; {title} and {count} are filled there.
export const COPY_KEYS = {
  nameLabel: { default: "Your name", max: 40 },
  emailLabel: { default: "Email", max: 40 },
  optionalLabel: { default: "(optional)", max: 40 },
  connectingLabel: { default: "Connecting…", max: 40 },
  connectingLine: { default: "Connecting to your conversation…", max: 160 },
  emptyLine: { default: "Send a message to start the conversation.", max: 160 },
  reconnectHeading: { default: "Reconnect to this chat", max: 160 },
  unavailableHeading: { default: "Chat unavailable", max: 160 },
  reconnectLabel: { default: "Reconnect", max: 40 },
  retryLabel: { default: "Try again", max: 40 },
  refreshLabel: { default: "Refresh chat", max: 40 },
  draftSavedLine: { default: "Your draft is saved.", max: 160 },
  reconnectLine: { default: "Reconnecting lets you start a conversation in this chat again.", max: 160 },
  draftCopiedBody: { default: "Your saved draft will be copied into the reconnected chat when you continue. The original draft stays saved.", max: 300 },
  addressLine: { default: "Check the chat address and try again.", max: 160 },
  messageLabel: { default: "Message", max: 40 },
  messagePlaceholder: { default: "Write your message…", max: 160 },
  footerLine: { default: "Your message goes to the team.", max: 160 },
  sendingLabel: { default: "Sending…", max: 40 },
  sendLabel: { default: "Send message", max: 40 },
  retryMessageLabel: { default: "Retry message", max: 40 },
  olderLabel: { default: "Load older messages", max: 40 },
  olderLoadingLabel: { default: "Loading older messages…", max: 40 },
  // Beside every reply the agent wrote, so a visitor always knows an answer came from AI. An empty field keeps it.
  agentReplyLabel: { default: "AI", max: 40 },
  olderFailedLine: { default: "Older messages could not be loaded. Try again.", max: 160 },
  newConversationLabel: { default: "New conversation", max: 40 },
  closeLabel: { default: "Close chat", max: 40 },
  sendFailedSuffix: { default: "Your text is saved. Retry, or edit to start a new send.", max: 160 },
  emailIntroHint: { default: "Add your email and we'll let you know when someone replies.", max: 160 },
  emailPromptLine: { default: "Get replies by email, so you don't have to keep this page open.", max: 160 },
  emailPlaceholder: { default: "you@example.com", max: 160 },
  emailSaveLabel: { default: "Notify me", max: 40 },
  emailSavingLabel: { default: "Saving…", max: 40 },
  emailOnLine: { default: "We'll email {email} when someone replies.", max: 160 },
  emailChangeLabel: { default: "Change", max: 40 },
  emailDismissLabel: { default: "Not now", max: 40 },
  emailExpiredLine: { default: "That email link has expired. Start a conversation here, or use the link in a newer email.", max: 160 },
  launcherOpenLabel: { default: "Open chat with {title}", max: 40 },
  launcherCloseLabel: { default: "Close chat with {title}", max: 40 },
  unreadOneLabel: { default: "1 unread reply", max: 40 },
  unreadManyLabel: { default: "{count} unread replies", max: 40 },
  loadFailedLine: { default: "The chat did not load.", max: 160 },
  loadRetryLabel: { default: "Try again", max: 40 },
} as const satisfies Record<string, { default: string; max: number }>;

export type CopyKey = keyof typeof COPY_KEYS;

export const LAUNCHER_COPY_KEYS = ["launcherOpenLabel", "launcherCloseLabel", "unreadOneLabel", "unreadManyLabel", "loadFailedLine", "loadRetryLabel"] as const;
export type LauncherCopyKey = (typeof LAUNCHER_COPY_KEYS)[number];

function invalid(message: string): AppError {
  return new AppError("invalid_embed_settings", 400, message);
}

// The full map the frames render from: each override over its default, an empty override meaning the default.
export function resolveCopy(overrides: Record<string, string>): Record<CopyKey, string> {
  const copy = {} as Record<CopyKey, string>;
  for (const key of Object.keys(COPY_KEYS) as CopyKey[]) copy[key] = overrides[key]?.trim() || COPY_KEYS[key].default;
  return copy;
}

// What a save may store: known keys only, trimmed, within each key's length; empty values are dropped (the default).
export function validateCopy(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid("The copy overrides are an object of key to text.");
  const clean: Record<string, string> = {};
  for (const [key, text] of Object.entries(value as Record<string, unknown>)) {
    if (!Object.hasOwn(COPY_KEYS, key)) throw invalid(`${key} is not a copy key.`);
    if (typeof text !== "string") throw invalid(`${key} must be text.`);
    const trimmed = text.trim();
    if (!trimmed) continue;
    const max = COPY_KEYS[key as CopyKey].max;
    if (trimmed.length > max) throw invalid(`${key} is up to ${max} characters.`);
    clean[key] = trimmed;
  }
  return clean;
}
