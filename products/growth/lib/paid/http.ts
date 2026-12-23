import { request as httpsRequest } from "node:https";
import { hostIsPublic, outboundSafeLookup } from "@codefox/shared/net/outbound.ts";
import { HEAD } from "@/lib/brand/head";
import { env } from "@/lib/config/env";
import { AdPlatformError } from "./platforms/types";

/**
 * The one way the paid area talks to the world: HTTPS only, to the origins the caller allows; the socket dials only
 * addresses the shared guard vetted (`outboundSafeLookup`); no redirect is followed. A failure before an answer is
 * `transient` and run again, so every write a route makes must be safe to repeat (an audience is looked for by name
 * before one is made; an event carries Growth's id). Tests swap the transport, never the guard's allowlist or
 * pre-check.
 */

export interface AdsRequest {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  url: string;
  headers?: Record<string, string>;
  body?: string;
  allow: readonly string[];
  timeoutMs?: number;
}

export interface AdsResponse {
  status: number;
  headers: Record<string, string>;
  text(): string;
  json<T = unknown>(): T;
}

export type AdsTransport = (req: AdsRequest) => Promise<AdsResponse>;

const DEFAULT_TIMEOUT_MS = 20_000;
const MAX_BYTES = 4_000_000;

/** Method and address only, never a body or a header. */
export const ADS_CALLS: Array<{ method: string; url: string; at: Date }> = [];

export function adsResponseOf(status: number, headers: Record<string, string>, body: Uint8Array): AdsResponse {
  const text = () => new TextDecoder().decode(body);
  return {
    status,
    headers,
    text,
    json<T>() {
      try {
        return JSON.parse(text()) as T;
      } catch {
        throw new AdPlatformError("transient", `The answer was not JSON (status ${status}).`);
      }
    },
  };
}

const nodeTransport: AdsTransport = (req) =>
  new Promise((resolve, reject) => {
    const limit = req.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const r = httpsRequest(
      new URL(req.url),
      {
        method: req.method,
        lookup: outboundSafeLookup() as never,
        headers: { "user-agent": `${HEAD.name} (+${env().BASE_URL})`, accept: "application/json", "accept-encoding": "identity", ...(req.headers ?? {}) },
        timeout: limit,
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > MAX_BYTES) res.destroy(new AdPlatformError("transient", `The answer was over ${MAX_BYTES} bytes.`));
          else chunks.push(chunk);
        });
        res.on("error", (err) => reject(err instanceof AdPlatformError ? err : new AdPlatformError("transient", "The connection ended before the answer did.")));
        res.on("end", () => {
          const headers: Record<string, string> = {};
          for (const [k, v] of Object.entries(res.headers)) if (v !== undefined) headers[k.toLowerCase()] = Array.isArray(v) ? v.join(", ") : v;
          resolve(adsResponseOf(res.statusCode ?? 0, headers, new Uint8Array(Buffer.concat(chunks))));
        });
      },
    );
    const whole = setTimeout(() => r.destroy(new AdPlatformError("transient", "No whole answer in time.")), limit);
    r.on("close", () => clearTimeout(whole));
    r.on("timeout", () => r.destroy(new AdPlatformError("transient", "No answer in time.")));
    r.on("error", (err) => reject(err instanceof AdPlatformError ? err : new AdPlatformError("transient", "The service could not be reached.")));
    if (req.body !== undefined) r.write(req.body);
    r.end();
  });

let transport: AdsTransport = nodeTransport;
let precheck: (host: string) => Promise<boolean> = (host) => hostIsPublic(host);

/** For the opt-in live script alone (`scripts/paid-live-zernio.ts`). */
export const liveAdsTransport: AdsTransport = (req) => nodeTransport(req);

/** Tests only: answer from recorded exchanges, never the network. Null puts the real one back. */
export function setAdsTransportForTests(t: AdsTransport | null, opts: { hostCheck?: (host: string) => Promise<boolean> } = {}): void {
  transport = t ?? nodeTransport;
  precheck = opts.hostCheck ?? ((host) => hostIsPublic(host));
}

export const ADS_REFUSED_HOST = "That address cannot be reached from here: it is not the ad service's own address.";

export async function adsRequest(req: AdsRequest): Promise<AdsResponse> {
  let url: URL;
  try {
    url = new URL(req.url);
  } catch {
    throw new AdPlatformError("invalid", "That is not an address.");
  }
  if (url.protocol !== "https:" || url.username || url.password || !req.allow.includes(url.origin)) throw new AdPlatformError("invalid", ADS_REFUSED_HOST);
  if (!(await precheck(url.hostname))) throw new AdPlatformError("transient", ADS_REFUSED_HOST);
  // Kept only under test: a running server reads nothing from it, so it never grows for the life of a worker.
  if (process.env.NODE_ENV === "test") ADS_CALLS.push({ method: req.method, url: `${url.origin}${url.pathname}`, at: new Date() });
  return transport({ ...req, url: url.toString() });
}
