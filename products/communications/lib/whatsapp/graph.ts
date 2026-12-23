import type { WhatsAppBackend, WhatsAppOutcome, WhatsAppSender } from "./backend";

// Meta's WhatsApp Cloud API, over HTTPS from this server with the operator's own access token.

/** Pinned, not floating: a graph version that moves under a running install changes payloads without a deploy. */
const GRAPH_VERSION = "v21.0";
export const GRAPH_API = `https://graph.facebook.com/${GRAPH_VERSION}`;

const TIMEOUT_MS = 15_000;
const DEFAULT_RETRY_AFTER_MS = 30_000;

// Meta's error codes rather than its messages: a message changes, and can carry the recipient's number, which must
// not reach a log.
// These mean the token is finished. 190 covers expired, revoked and invalidated by a password change.
const TOKEN_CODES = new Set([190, 102, 10, 200, 2500]);
// The 24-hour window. 131047 is "re-engagement message" — the customer has not written for 24 hours, so only an
// approved template may go out. 131051 is an unsupported message type for the same rule.
const WINDOW_CODES = new Set([131047, 131051]);
// This recipient cannot receive it, however many times it is tried.
const UNDELIVERABLE_CODES = new Set([131026, 131052, 133010]);
// Meta's own transient failures.
const RETRY_CODES = new Set([1, 2, 4, 131000, 131016, 133000]);
const RATE_LIMIT_CODES = new Set([130429, 80007, 613]);

const str = (value: unknown, max = 200): string | null =>
  typeof value === "string" && value.length > 0 && value.length <= max ? value : null;

/** Sorts a Cloud API error into what the outbox does about it. */
function classifyGraphError(code: number | null, status: number): Exclude<WhatsAppOutcome<never>, { kind: "ok" }> {
  if (code !== null) {
    if (RATE_LIMIT_CODES.has(code)) return { kind: "rate_limited", retryAfterMs: DEFAULT_RETRY_AFTER_MS };
    if (TOKEN_CODES.has(code)) return { kind: "token", code: `meta_${code}` };
    if (WINDOW_CODES.has(code)) return { kind: "window", code: `meta_${code}` };
    if (UNDELIVERABLE_CODES.has(code)) return { kind: "undeliverable", code: `meta_${code}` };
    if (RETRY_CODES.has(code)) return { kind: "retry", code: `meta_${code}` };
    return { kind: "refused", code: `meta_${code}` };
  }
  if (status === 429) return { kind: "rate_limited", retryAfterMs: DEFAULT_RETRY_AFTER_MS };
  if (status >= 500) return { kind: "retry", code: `http_${status}` };
  if (status === 401 || status === 403) return { kind: "token", code: `http_${status}` };
  return { kind: "refused", code: `http_${status}` };
}

export function graphBackend(fetcher: typeof fetch = fetch): WhatsAppBackend {
  async function call<T>(
    path: string,
    token: string,
    init: { method: "GET" | "POST"; payload?: Record<string, unknown> },
    pick: (body: Record<string, unknown>) => T | null,
  ): Promise<WhatsAppOutcome<T>> {
    let response: Response;
    try {
      response = await fetcher(`${GRAPH_API}/${path}`, {
        method: init.method,
        // The token travels in the header, never the URL, so nothing that logs a request line records it.
        headers: {
          authorization: `Bearer ${token}`,
          ...(init.payload ? { "content-type": "application/json" } : {}),
        },
        ...(init.payload ? { body: JSON.stringify(init.payload) } : {}),
        redirect: "manual",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      const name = error instanceof Error ? error.name : "";
      // A timeout may have sent it. The outbox treats `ambiguous` as possibly-delivered, as Slack's does.
      return { kind: "retry", code: name === "TimeoutError" || name === "AbortError" ? "ambiguous" : "network" };
    }
    if (response.status >= 300 && response.status < 400) return { kind: "refused", code: `http_${response.status}` };

    let body: Record<string, unknown>;
    try {
      body = (await response.json()) as Record<string, unknown>;
    } catch {
      return response.ok ? { kind: "retry", code: "invalid_response" } : classifyGraphError(null, response.status);
    }
    const error = body.error as Record<string, unknown> | undefined;
    if (error) {
      const code = typeof error.code === "number" ? error.code : null;
      // `error_subcode` distinguishes some window refusals; it is read only to sort, never stored.
      return classifyGraphError(code, response.status);
    }
    if (!response.ok) return classifyGraphError(null, response.status);
    const value = pick(body);
    return value === null ? { kind: "refused", code: "invalid_response" } : { kind: "ok", value };
  }

  return {
    sender: (token, phoneNumberId) =>
      call<WhatsAppSender>(`${phoneNumberId}?fields=display_phone_number,verified_name`, token, { method: "GET" }, (body) => {
        const id = str(body.id, 32);
        if (!id) return null;
        return { phoneNumberId: id, displayNumber: str(body.display_phone_number, 32), verifiedName: str(body.verified_name, 200) };
      }),

    sendText: (token, input) =>
      call<{ wamid: string }>(`${input.phoneNumberId}/messages`, token, {
        method: "POST",
        payload: {
          messaging_product: "whatsapp",
          recipient_type: "individual",
          to: input.to,
          type: "text",
          // Meta never fetches a URL the agent or a staff member typed, the way Slack posts turn unfurling off.
          text: { preview_url: false, body: input.body },
        },
      }, (body) => {
        const messages = Array.isArray(body.messages) ? (body.messages as Record<string, unknown>[]) : [];
        const wamid = str(messages[0]?.id, 200);
        return wamid ? { wamid } : null;
      }),

    markRead: (token, input) =>
      call<true>(`${input.phoneNumberId}/messages`, token, {
        method: "POST",
        payload: { messaging_product: "whatsapp", status: "read", message_id: input.wamid },
      }, () => true as const),

    sendTemplate: (token, input) =>
      call<{ wamid: string }>(`${input.phoneNumberId}/messages`, token, {
        method: "POST",
        payload: {
          messaging_product: "whatsapp",
          recipient_type: "individual",
          to: input.to,
          type: "template",
          template: {
            name: input.name,
            language: { code: input.language },
            ...(input.variables.length ? { components: [{ type: "body", parameters: input.variables.map((text) => ({ type: "text", text })) }] } : {}),
          },
        },
      }, (body) => {
        const messages = Array.isArray(body.messages) ? (body.messages as Record<string, unknown>[]) : [];
        const wamid = str(messages[0]?.id, 200);
        return wamid ? { wamid } : null;
      }),

    templates: (token, wabaId) =>
      call(`${wabaId}/message_templates?fields=name,language,category,status&status=APPROVED&limit=250`, token, { method: "GET" }, (body) => {
        const data = Array.isArray(body.data) ? (body.data as Record<string, unknown>[]) : [];
        return data.flatMap((t) => {
          const name = str(t.name, 512), language = str(t.language, 15), category = str(t.category, 40), status = str(t.status, 40);
          return name && language && category && status ? [{ name, language, category, status }] : [];
        });
      }),
  };
}
