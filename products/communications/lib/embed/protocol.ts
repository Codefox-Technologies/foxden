import { LAUNCHER_COPY_KEYS } from "./copy";
import type { EmbedAppearance, LauncherAppearance, LauncherCopy } from "./types";

export const TOKEN_PATTERN = /^[A-Za-z0-9_-]{20,128}$/;
export const ASK_TEXT_LIMIT = 500;

export type ParentMessage =
  | { type: "hello"; token?: string }
  | { type: "open" }
  | { type: "close" }
  | { type: "sleep" }
  | { type: "ask"; text: string };
export type FrameMessage =
  | { type: "ready"; launcher: LauncherAppearance }
  | { type: "session"; token?: string; sessionId?: string; expiresAt?: string }
  | { type: "unread"; count: number }
  | { type: "close" };

export function launcherOf(appearance: EmbedAppearance): LauncherAppearance {
  const copy = {} as LauncherCopy;
  for (const key of LAUNCHER_COPY_KEYS) copy[key] = appearance.copy[key];
  return { title: appearance.title, accent: appearance.accent, ink: appearance.ink, position: appearance.position, copy };
}

// The frames trust nothing about a message beyond this shape; the origin check happens before this is called.
export function parseParentMessage(data: unknown): ParentMessage | null {
  if (!data || typeof data !== "object") return null;
  const { type, token } = data as { type?: unknown; token?: unknown };
  if (type === "hello") {
    if (token === undefined) return { type: "hello" };
    return typeof token === "string" && TOKEN_PATTERN.test(token) ? { type: "hello", token } : null;
  }
  if (type === "open" || type === "close" || type === "sleep") return { type };
  if (type === "ask") {
    const { text } = data as { text?: unknown };
    if (typeof text !== "string") return null;
    const trimmed = text.trim();
    return trimmed && trimmed.length <= ASK_TEXT_LIMIT ? { type: "ask", text: trimmed } : null;
  }
  return null;
}
