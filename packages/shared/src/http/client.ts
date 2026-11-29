/**
 * The browser's side of a JSON endpoint: `apiFetch<T>` and the `ApiError` it
 * throws. Offline becomes `ApiError.OFFLINE` with a sentence (an abort is
 * rethrown untouched); a bare status gets a plain sentence. Error bodies are
 * read in every shape the suite answers with (problem+json, `{ error: { code,
 * message } }`, `{ error }`, `{ code }`, Nest's `{ message }`).
 */

export class ApiError extends Error {
  /** Not a response at all: the request never reached the server. */
  static readonly OFFLINE = 0;

  constructor(
    readonly status: number,
    message: string,
    /** The server's machine code, or `request_failed` / `offline`. */
    readonly code: string = status === ApiError.OFFLINE ? "offline" : "request_failed",
  ) {
    super(message);
    this.name = "ApiError";
  }
}

const OFFLINE_MESSAGE = "Could not reach the server. Check your connection and try again.";

/** Pulse's table, minus its product name: said only when the server said nothing. */
const BY_STATUS: Record<number, string> = {
  401: "Your session has ended. Sign in again to continue.",
  403: "You do not have access to that.",
  404: "That is no longer here — it may have been moved or deleted.",
  408: "That took too long. Try again.",
  409: "Someone changed this while you had it open. Reload and try again.",
  413: "That is too large.",
  429: "Too many requests in a row. Give it a moment.",
};

function statusMessage(status: number): string {
  return BY_STATUS[status] ?? (status >= 500 ? "The server had a problem handling that. Try again in a moment." : "The request failed. Please try again.");
}

function str(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() ? v : undefined;
}

/** `{ message, code }` from whichever error shape the body is in. */
export function readErrorBody(body: unknown): { message?: string; code?: string } {
  if (typeof body !== "object" || body === null) return {};
  const b = body as Record<string, unknown>;
  const nested = typeof b.error === "object" && b.error !== null ? (b.error as Record<string, unknown>) : undefined;
  const message =
    str(nested?.message) ??
    str(b.error) ??
    str(b.detail) ??
    (Array.isArray(b.message) ? str(b.message.join("; ")) : str(b.message)) ??
    str(b.title);
  return { message, code: str(nested?.code) ?? str(b.code) };
}

/**
 * Parsed body, or throw `ApiError`. A string body is sent as JSON unless the
 * caller set a type; `FormData` keeps its boundary; 204 resolves to `undefined`.
 */
export async function apiFetch<T>(url: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (typeof init.body === "string" && !headers.has("content-type")) headers.set("content-type", "application/json");
  let res: Response;
  try {
    res = await fetch(url, { ...init, headers });
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") throw err;
    throw new ApiError(ApiError.OFFLINE, OFFLINE_MESSAGE);
  }
  const text = res.status === 204 ? "" : await res.text().catch(() => "");
  let body: unknown;
  try {
    body = text ? JSON.parse(text) : undefined;
  } catch {
    body = undefined;
  }
  if (!res.ok) {
    const { message, code } = readErrorBody(body);
    throw new ApiError(res.status, message ?? statusMessage(res.status), code);
  }
  return body as T;
}
