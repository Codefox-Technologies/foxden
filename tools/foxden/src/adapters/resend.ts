/**
 * Resend API adapter: only what `foxden doctor`'s R12 email-webhook check
 * needs today: list the webhooks registered under one API key so the check
 * can prove the install's callback URL is registered. Everything through the
 * injected `fetchImpl` (same seam as `commands/status.ts` and doctor's
 * egress-ghcr probe), no ambient network I/O.
 * Corsac (Sign) is the reason: with no registered webhook the SMTP path
 * silently loses bounce/delivery events: legal evidence for an e-signature
 * product, not telemetry. `RESEND_LIST_ENDPOINT` is a build-time constant, not
 * a manifest field: Resend has one endpoint and every install uses it.
 */

const RESEND_LIST_ENDPOINT = "https://api.resend.com/webhooks";
const DEFAULT_TIMEOUT_MS = 5000;

export interface ResendWebhook {
  /** Callback URL Resend POSTs deliveries to. */
  endpoint: string;
  id: string;
}

export type ResendResult =
  | { ok: true; webhooks: ResendWebhook[] }
  /** The API answered non-2xx (401 bad key, 404 wrong path, 5xx outage):
   * the check warns rather than silently skipping. */
  | { ok: false; kind: "http"; status: number }
  /** No usable answer: DNS, TLS, timeout. Distinct from `http` so the fix
   * line names the right thing. */
  | { ok: false; kind: "transport"; error: string };

interface RawWebhook {
  id?: unknown;
  endpoint?: unknown;
  url?: unknown;
}

/** GET https://api.resend.com/webhooks: a parsed list or a tagged failure,
 * never a throw for a network or HTTP problem. An unexpected shape (malformed
 * JSON with a 200) surfaces as a transport error: a check that cannot read the
 * response cannot verify anything either. */
export async function listWebhooks(
  fetchImpl: typeof fetch,
  apiKey: string,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
): Promise<ResendResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(RESEND_LIST_ENDPOINT, {
      method: "GET",
      headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
      signal: controller.signal,
    });
    if (!res.ok) return { ok: false, kind: "http", status: res.status };
    const body = (await res.json()) as { data?: RawWebhook[] } | RawWebhook[];
    const raw = Array.isArray(body) ? body : Array.isArray(body?.data) ? body.data : [];
    const webhooks: ResendWebhook[] = [];
    for (const w of raw) {
      const endpoint = typeof w.endpoint === "string" ? w.endpoint : typeof w.url === "string" ? w.url : null;
      const id = typeof w.id === "string" ? w.id : null;
      if (endpoint !== null && id !== null) webhooks.push({ endpoint, id });
    }
    return { ok: true, webhooks };
  } catch (err) {
    return { ok: false, kind: "transport", error: (err as Error).message };
  } finally {
    clearTimeout(timer);
  }
}
