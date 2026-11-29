import type { BrandIdentity } from "./brand";

/**
 * The install's assistant identity, and the hand-off from a meeting's Ask to a
 * chat that lives somewhere else.
 *
 * An organisation that already runs one chat for everything (Acme Chat, in the
 * firm's platform) does not want a second, meeting-only chat inside Arctic
 * answering in a different voice. Two install settings turn that on, both
 * unset by default, and an install that sets neither is unchanged:
 *
 *  - `ASSISTANT_NAME` renames the in-meeting helper on screen (the Sidecar
 *    button and panel, the Ask action). Cosmetic.
 *  - `ASSISTANT_CHAT_URL` is the one value that cannot be derived from branding:
 *    where the other chat is. When set, the meeting's Ask tab opens that chat
 *    with the meeting attached, and the in-app Ask endpoint is switched off.
 *
 * Both are `CONFIG_FIELDS` entries, so they are saved with `set_install_config`
 * or Settings and only fall back to the environment of the same name for a box
 * provisioned before anyone opened Settings (lib/app-config-core.ts).
 *
 * Pure: no `server-only`, no database. The resolver takes the settings reader
 * as an argument so client code can import the builders from here.
 */

export const ASSISTANT_NAME_KEY = "ASSISTANT_NAME";
export const ASSISTANT_CHAT_URL_KEY = "ASSISTANT_CHAT_URL";

/** One short label: it sits in a button and a panel title. */
export const ASSISTANT_NAME_MAX = 40;

/** The chat's page. Pinned, because the hand-off contract is defined against it. */
export const ASSISTANT_CHAT_PATH = "/acme-chat";

/** What the chat calls a Acme meet meeting in `?attach=`. */
export const ASSISTANT_ATTACH_KIND = "acmemeeting";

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
 * The chat URL must be an https page at exactly `/acme-chat`, with no
 * credentials, query or fragment of its own: the link built from it adds the
 * only query the contract defines, and anything else would be sent to that host
 * alongside a meeting id.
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
 * Read both settings. A configured value that fails validation throws: the
 * save path refuses it, so only a hand-edited environment can reach here, and
 * hiding the hand-off (or rendering a link to a place nobody chose) would be a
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
 * The link that opens the chat on a meeting:
 * `<chat>?attach=acmemeeting:<meeting id>[&draft=<text>]`.
 *
 * The meeting id and draft are checked here as the chat checks them, so a bad
 * one fails in the caller's hands rather than as a refused page in another tab.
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

/**
 * The Sidecar's name on screen: the assistant name when the install gave one,
 * the product's own wording otherwise.
 */
export function sidecarName(brand: Pick<BrandIdentity, "name" | "assistantName">): string {
  return brand.assistantName ?? `${brand.name} Sidecar`;
}
