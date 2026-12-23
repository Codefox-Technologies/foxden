/**
 * `ASSISTANT_NAME` only names the chat. `ASSISTANT_CHAT_URL` hands the meeting's Ask to that chat and switches
 * the in-app Ask endpoint off. Both unset by default. Pure: the reader is an argument, so client code can
 * import the builders.
 */

export const ASSISTANT_NAME_KEY = "ASSISTANT_NAME";
export const ASSISTANT_CHAT_URL_KEY = "ASSISTANT_CHAT_URL";

const ASSISTANT_NAME_MAX = 40;

/** Pinned: the hand-off is defined against it. */
const ASSISTANT_CHAT_PATH = "/acme-chat";

/** What the chat calls a Acme meet meeting in `?attach=`. */
const ASSISTANT_ATTACH_KIND = "acmemeeting";

/** The most draft text the chat accepts (its Acme_CHAT_MAX_DRAFT_CHARS). */
export const ASSISTANT_DRAFT_MAX = 4000;

/** Arctic's meeting id: `m_` and twelve lower-case hex characters. */
const MEETING_ID = /^m_[0-9a-f]{12}$/;

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

export function assistantNameIssue(value: string): string | null {
  const v = value.trim();
  if (v.length > ASSISTANT_NAME_MAX) return `Assistant name must be ${ASSISTANT_NAME_MAX} characters or fewer.`;
  if (CONTROL_CHARS.test(v)) return "Assistant name must be a single line of plain text.";
  return null;
}

/**
 * https at exactly `/acme-chat`, with no credentials, query or fragment: anything else would be sent to that
 * host beside a meeting id.
 */
export function assistantChatUrlIssue(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return "Chat address must be a full https:// address.";
  }
  if (url.protocol !== "https:") return "Chat address must use https://.";
  if (url.username || url.password) return "Chat address must not carry a username or password.";
  if (url.search || url.hash) return "Chat address must not carry a query or fragment.";
  if (url.pathname.replace(/\/+$/, "") !== ASSISTANT_CHAT_PATH) {
    return `Chat address must end in ${ASSISTANT_CHAT_PATH}.`;
  }
  return null;
}

export interface AssistantIdentity {
  name?: string;
  chatUrl?: string;
}

/**
 * An invalid value throws: only a hand-edited environment can hold one, and hiding the hand-off would be a
 * silent fallback.
 */
export function resolveAssistant(get: (key: string) => string | undefined): AssistantIdentity {
  const out: AssistantIdentity = {};
  const name = get(ASSISTANT_NAME_KEY)?.trim();
  if (name) {
    const issue = assistantNameIssue(name);
    if (issue) throw new Error(`${ASSISTANT_NAME_KEY}: ${issue}`);
    out.name = name;
  }
  const url = get(ASSISTANT_CHAT_URL_KEY)?.trim();
  if (url) {
    const issue = assistantChatUrlIssue(url);
    if (issue) throw new Error(`${ASSISTANT_CHAT_URL_KEY}: ${issue}`);
    out.chatUrl = url;
  }
  return out;
}

/**
 * `<chat>?attach=acmemeeting:<meeting id>[&draft=<text>]`. Checked here as the chat checks them, so a bad
 * value fails at the caller.
 */
export function assistantHandoffUrl(chatUrl: string, meetingId: string, draft?: string): string {
  const issue = assistantChatUrlIssue(chatUrl);
  if (issue) throw new Error(issue);
  if (!MEETING_ID.test(meetingId)) throw new Error(`Not a Acme meet meeting id: ${meetingId.slice(0, 40)}`);
  const text = draft?.trim();
  if (text && text.length > ASSISTANT_DRAFT_MAX) {
    throw new Error(`Draft is longer than ${ASSISTANT_DRAFT_MAX} characters.`);
  }
  const url = new URL(chatUrl.trim());
  url.pathname = ASSISTANT_CHAT_PATH;
  url.searchParams.append("attach", `${ASSISTANT_ATTACH_KIND}:${meetingId}`);
  if (text) url.searchParams.set("draft", text);
  return url.toString();
}
