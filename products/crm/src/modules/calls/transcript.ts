import { env } from "@/config/env";
import { hostIsSafe, ssrfSafeAgent } from "@/common/outbound";

export { hostIsSafe };

/**
 * The webhook's `transcript_url` is templated, not a fixed CloudTalk contract, so its host, auth and type
 * are unknown: an authless GET, then Basic auth on 401/403, and the body is stored only when it is text.
 * Redirects are not followed and there is no host allowlist, which would refuse signed CDN links: the
 * private-IP block is the hard limit.
 */

const TIMEOUT_MS = 10_000;
const MAX_BYTES = 256 * 1024;
const MAX_CHARS = 50_000;

export type TranscriptResult =
  /** `model`: what heard it, where the transcriber says. */
  | { status: "ok"; text: string; model?: string }
  | { status: "skip"; reason: string }
  | { status: "retry"; reason: string };

/** Null if the body is not storable text. */
export function parseTranscript(contentType: string, body: string): string | null {
  const ct = contentType.toLowerCase();
  if (ct.includes("application/json")) {
    try {
      const text = pickJsonText(JSON.parse(body));
      return text ? clamp(text) : null;
    } catch {
      return null;
    }
  }
  if (ct.includes("text/html")) {
    const stripped = body
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    return stripped ? clamp(stripped) : null;
  }
  if (ct.includes("text/")) {
    // text/plain, text/vtt, text/csv, …
    const t = body.trim();
    return t ? clamp(t) : null;
  }
  return null; // audio/*, application/pdf, application/octet-stream, …
}

function pickJsonText(j: unknown): string | null {
  if (typeof j === "string") return j;
  if (j && typeof j === "object") {
    const o = j as Record<string, unknown>;
    for (const k of ["transcript", "text", "content", "body"]) {
      if (typeof o[k] === "string" && o[k]) return o[k] as string;
    }
    const segs = o.segments ?? o.utterances ?? o.messages;
    if (Array.isArray(segs)) {
      const parts = segs
        .map((s) => (s && typeof s === "object" ? (s as Record<string, unknown>).text : null))
        .filter((x): x is string => typeof x === "string");
      if (parts.length) return parts.join(" ");
    }
  }
  return null;
}

function clamp(s: string): string {
  return s.length > MAX_CHARS ? s.slice(0, MAX_CHARS) : s;
}

export async function fetchCallTranscript(url: string): Promise<TranscriptResult> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { status: "skip", reason: "invalid url" };
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return { status: "skip", reason: `unsupported protocol ${parsed.protocol}` };
  }
  if (!(await hostIsSafe(parsed.hostname))) {
    return { status: "skip", reason: `blocked host ${parsed.hostname}` };
  }

  const keyId = env().CLOUDTALK_API_KEY_ID;
  const secret = env().CLOUDTALK_API_SECRET;
  const authHeader =
    keyId && secret ? `Basic ${Buffer.from(`${keyId}:${secret}`).toString("base64")}` : null;

  const attempt = async (withAuth: boolean): Promise<Response> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      return await fetch(url, {
        redirect: "manual", // don't follow cross-host redirects (SSRF)
        signal: controller.signal,
        headers: withAuth && authHeader ? { authorization: authHeader } : {},
        // Pin the connection to a validated public IP, which closes the rebind window.
        dispatcher: ssrfSafeAgent,
      } as RequestInit);
    } finally {
      clearTimeout(timer);
    }
  };

  let res: Response;
  try {
    res = await attempt(false);
    if ((res.status === 401 || res.status === 403) && authHeader) res = await attempt(true);
  } catch (err) {
    return { status: "retry", reason: err instanceof Error ? err.message : "fetch failed" };
  }

  if (res.type === "opaqueredirect" || (res.status >= 300 && res.status < 400)) {
    return { status: "skip", reason: "redirect not followed" };
  }
  if (res.status === 401 || res.status === 403) {
    return {
      status: "skip",
      reason: `auth required (${res.status}); set CLOUDTALK_API_KEY_ID/SECRET`,
    };
  }
  // Not ready yet: the provider is still finalising the transcript, so retry.
  if (res.status === 404 || res.status === 408 || res.status === 425 || res.status === 429) {
    return { status: "retry", reason: `transcript not ready yet (${res.status})` };
  }
  if (res.status >= 400 && res.status < 500) return { status: "skip", reason: `client error ${res.status}` };
  if (res.status >= 500) return { status: "retry", reason: `server error ${res.status}` };

  const declared = Number(res.headers.get("content-length") ?? 0);
  if (declared > MAX_BYTES) return { status: "skip", reason: `too large (${declared} bytes)` };

  const contentType = res.headers.get("content-type") ?? "";
  const buf = await res.arrayBuffer();
  if (buf.byteLength > MAX_BYTES) return { status: "skip", reason: `too large (${buf.byteLength} bytes)` };

  const text = parseTranscript(contentType, Buffer.from(buf).toString("utf8"));
  if (!text) {
    return { status: "skip", reason: `not a text transcript (content-type: ${contentType || "unknown"})` };
  }
  return { status: "ok", text };
}
