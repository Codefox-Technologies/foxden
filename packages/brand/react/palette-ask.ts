/**
 * The pure half of Ask Codefox: when its row leads, which agent answers, and the parent's side of that agent's embed
 * protocol. The agent is Culpeo's (`products/communications`): the palette hosts its chat frame, says `hello`, then
 * `open` and the question as `ask`, exactly as `public/embed.js` does for a website, so the answer comes from the
 * agent's own knowledge, with its team behind it when it cannot answer.
 */
import type { SafeStorage } from "./storage.ts";

/** A Culpeo instance and the inbox whose agent answers. */
export type AskAgent = { origin: string; inbox: string };

/**
 * Codefox's own Culpeo (agent.codefox.ai), on the General inbox codefox.ai's widget opens: its AI assistant answers
 * from Codefox's published information about the suite. Its frame shows only on an origin that inbox's website
 * widget allows (Culpeo, Settings › Website widget), so the palette falls back to the hosted chat page elsewhere.
 * Not a default: the palette opens an agent only when Admin names one (`PALETTE_ASK_URL`), and Codefox's own
 * deployment names this one there.
 */
export const CODEFOX_AGENT: AskAgent = { origin: "https://agent.codefox.ai", inbox: "general" };

/** The frame refuses a longer question (Culpeo's `ASK_TEXT_LIMIT`). */
export const ASK_TEXT_LIMIT = 500;
/**
 * How long the frame has to answer `hello` once its page has loaded. A browser fires `load` for a frame it refused
 * too (an origin the inbox's widget does not allow), so this is what makes a refusal quick to say: the agent itself
 * answers about 150 ms after its page loads (measured from a codefox.ai site).
 */
export const ASK_AFTER_LOAD_MS = 4_000;
/** How long the frame has in all, for a page that never loads (no network): then the palette offers the hosted page. */
export const ASK_FRAME_TIMEOUT_MS = 10_000;
/** The session token's shape (Culpeo's `TOKEN_PATTERN`): anything else is never stored or sent. */
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{20,128}$/;

/** A question reads as one for the agent with three or more words or a trailing "?". */
export function asksFirst(query: string): boolean {
  const q = query.trim();
  return q.endsWith("?") || q.split(/\s+/).filter(Boolean).length >= 3;
}

const base = (agent: AskAgent) => agent.origin.replace(/\/+$/, "");
/** The chat frame the palette hosts. */
export const agentFrameUrl = (agent: AskAgent) => `${base(agent)}/embed/${encodeURIComponent(agent.inbox)}`;
/** The hosted chat page, for a new tab, or where the frame is not allowed. */
export const agentPageUrl = (agent: AskAgent) => `${base(agent)}/chat/${encodeURIComponent(agent.inbox)}`;
/** The agent's exact origin, which every message is posted to and checked against. */
export const agentOrigin = (agent: AskAgent) => new URL(agent.origin).origin;

/** What the palette says to the frame (Culpeo's `ParentMessage`, the parts the palette uses). */
export type ParentMessage = { type: "hello"; token?: string } | { type: "open" } | { type: "ask"; text: string };
/** What the frame says that the palette acts on; the launcher's look and the unread count are a website's, not ours. */
export type AgentFrameMessage = { type: "ready" } | { type: "session"; token?: string; expiresAt?: string } | { type: "close" };

/** The question as the frame takes it, or null when there is nothing to ask. */
export function askMessage(question: string): ParentMessage | null {
  const text = question.trim().slice(0, ASK_TEXT_LIMIT).trim();
  return text ? { type: "ask", text } : null;
}

/** One message from the frame, or null when it is not a shape the palette acts on. The origin is checked before this. */
export function parseFrameMessage(data: unknown): AgentFrameMessage | null {
  if (!data || typeof data !== "object") return null;
  const { type, token, expiresAt } = data as { type?: unknown; token?: unknown; expiresAt?: unknown };
  if (type === "ready" || type === "close") return { type };
  if (type !== "session") return null;
  return {
    type,
    ...(typeof token === "string" && TOKEN_PATTERN.test(token) ? { token } : {}),
    ...(typeof expiresAt === "string" ? { expiresAt } : {}),
  };
}

/**
 * The visitor session, for a browser that refuses the frame's cookie: the key `embed.js` keeps it under, so a widget
 * on the same origin and the palette are one conversation. Where cookies work (every product under the agent's own
 * site) the frame never hands one up and this stays empty.
 */
export const agentStorageKey = (agent: AskAgent) => `culpeo:${agentOrigin(agent)}:${agent.inbox}`;

export function readAgentToken(store: SafeStorage, agent: AskAgent, now = Date.now()): string | null {
  const key = agentStorageKey(agent);
  try {
    const kept = JSON.parse(store.get(key) ?? "null") as { token?: unknown; expiresAt?: unknown } | null;
    const fresh = typeof kept?.expiresAt !== "string" || Date.parse(kept.expiresAt) > now;
    if (kept && typeof kept.token === "string" && TOKEN_PATTERN.test(kept.token) && fresh) return kept.token;
  } catch {
    // Unreadable is the same as none.
  }
  store.remove(key);
  return null;
}

/** A `session` message: kept with a token, forgotten without one (the frame dropped a rejected session). */
export function writeAgentToken(store: SafeStorage, agent: AskAgent, session: { token?: string; expiresAt?: string }): void {
  const key = agentStorageKey(agent);
  if (session.token) store.set(key, JSON.stringify({ token: session.token, ...(session.expiresAt ? { expiresAt: session.expiresAt } : {}) }));
  else store.remove(key);
}

let asking = false;

/** Whether the palette was last closed on the agent (⌘K reopens it there); a reload starts on the list. */
export const recallAsking = (): boolean => asking;
export const rememberAsking = (value: boolean) => {
  asking = value;
};
