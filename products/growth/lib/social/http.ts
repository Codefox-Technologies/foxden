import { AsyncLocalStorage } from "node:async_hooks";
import { request as httpsRequest } from "node:https";
import { hostIsPublic, outboundSafeLookup } from "@codefox/shared/net/outbound.ts";
import { HEAD } from "@/lib/brand/head";
import { env } from "@/lib/config/env";
import { PRACTICE_INSTALL_WORDS, practiceGuardOn } from "@/lib/practice-guard/guard";
import { redact, SocialError } from "./errors";

/**
 * The one way the social area talks to the world. HTTPS only; the socket dials only addresses the shared guard vetted
 * (never a private, loopback, link-local or metadata address); no redirect is followed. Failures before the request
 * was written are `transient`; after, `in_doubt`, because the network may have taken it. Tests swap the transport,
 * never the guard's rules.
 */

/** Its exact length is said up front as `Content-Length`; never held whole in memory. */
export interface StreamBody {
  length: number;
  chunks(): AsyncIterable<Uint8Array>;
}
export const isStreamBody = (b: unknown): b is StreamBody => typeof b === "object" && b !== null && !(b instanceof Uint8Array) && typeof (b as StreamBody).chunks === "function";

export interface SocialRequest {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  url: string;
  headers?: Record<string, string>;
  body?: string | Uint8Array | StreamBody;
  /** A network's fixed API hosts; unset for a host a person or a document named. */
  allow?: readonly string[];
  timeoutMs?: number;
  maxBytes?: number;
  /** Past `maxBytes`, keep what was read rather than fail. */
  truncate?: boolean;
}

export interface SocialResponse {
  status: number;
  headers: Record<string, string>;
  body: Uint8Array;
  text(): string;
  json<T = unknown>(): T;
}

export type SocialTransport = (req: SocialRequest & { url: string }) => Promise<SocialResponse>;

/**
 * An instant, in ms: no request made inside a send may outlive it, so nothing a worker sent can still be in flight
 * when its claim runs out and another worker asks the network about it (`./publish.ts`).
 */
const sendDeadline = new AsyncLocalStorage<number>();

/** Every request inside `fn` ends by `at`. */
export function withSendDeadline<T>(at: number, fn: () => Promise<T>): Promise<T> {
  return sendDeadline.run(at, fn);
}

/** Null outside a send. */
export function sendTimeLeft(): number | null {
  const at = sendDeadline.getStore();
  return at === undefined ? null : at - Date.now();
}

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_BYTES = 1_000_000;

export function responseOf(status: number, headers: Record<string, string>, body: Uint8Array): SocialResponse {
  return {
    status,
    headers,
    body,
    text: () => new TextDecoder().decode(body),
    json<T>() {
      try {
        return JSON.parse(new TextDecoder().decode(body)) as T;
      } catch {
        throw new SocialError(status >= 200 && status < 300 ? "in_doubt" : "transient", `The answer was not JSON (status ${status}).`);
      }
    },
  };
}

const userAgent = (): string => `${HEAD.name} (+${env().BASE_URL})`;

const nodeTransport: SocialTransport = (req) =>
  new Promise((resolve, reject) => {
    let wrote = false;
    const url = new URL(req.url);
    const limit = req.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const r = httpsRequest(
      url,
      {
        method: req.method,
        lookup: outboundSafeLookup() as never,
        headers: { "user-agent": userAgent(), accept: "application/json", "accept-encoding": "identity", ...(req.headers ?? {}), ...(isStreamBody(req.body) ? { "content-length": String(req.body.length) } : {}) },
        // Idle: no byte for this long ends it. The whole request has its own deadline below.
        timeout: limit,
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        const cap = req.maxBytes ?? DEFAULT_MAX_BYTES;
        res.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > cap && req.truncate) {
            chunks.push(chunk.subarray(0, chunk.length - (size - cap)));
            res.destroy();
            finish();
          } else if (size > cap) res.destroy(new SocialError(wrote ? "in_doubt" : "transient", `The answer was over ${cap} bytes.`));
          else chunks.push(chunk);
        });
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          const headers: Record<string, string> = {};
          for (const [k, v] of Object.entries(res.headers)) if (v !== undefined) headers[k.toLowerCase()] = Array.isArray(v) ? v.join(", ") : v;
          resolve(responseOf(res.statusCode ?? 0, headers, new Uint8Array(Buffer.concat(chunks))));
        };
        res.on("error", (err) => {
          if (!done) reject(err instanceof SocialError ? err : new SocialError(wrote ? "in_doubt" : "transient", redact(err)));
        });
        res.on("end", finish);
      },
    );
    r.on("finish", () => {
      wrote = true;
    });
    // A server that trickles a byte at a time included.
    const whole = setTimeout(() => r.destroy(new SocialError(wrote ? "in_doubt" : "transient", "No whole answer in time.")), limit);
    r.on("close", () => clearTimeout(whole));
    r.on("timeout", () => r.destroy(new SocialError(wrote ? "in_doubt" : "transient", "No answer in time.")));
    r.on("error", (err) => reject(err instanceof SocialError ? err : new SocialError(wrote ? "in_doubt" : "transient", redact(err))));
    const body = req.body;
    if (isStreamBody(body)) {
      // A body cut short ends the request before it is whole, so nothing was taken.
      void (async () => {
        try {
          for await (const chunk of body.chunks()) {
            if (r.destroyed) return;
            if (!r.write(chunk)) await new Promise<void>((go) => {
              const on = () => {
                r.off("drain", on);
                r.off("close", on);
                go();
              };
              r.on("drain", on);
              r.on("close", on);
            });
          }
          if (!r.destroyed) r.end();
        } catch (err) {
          r.destroy(new SocialError("transient", redact(err)));
        }
      })();
      return;
    }
    if (body !== undefined) r.write(body);
    r.end();
  });

let transport: SocialTransport = nodeTransport;

/** For the opt-in live check alone (`scripts/social-live-check.ts`). */
export const liveTransport: SocialTransport = (req) => nodeTransport(req);
let precheck: (host: string) => Promise<boolean> = (host) => hostIsPublic(host);

/** Null puts the real one back. */
export function setSocialTransportForTests(t: SocialTransport | null, opts: { hostCheck?: (host: string) => Promise<boolean> } = {}): void {
  transport = t ?? nodeTransport;
  precheck = opts.hostCheck ?? ((host) => hostIsPublic(host));
}

// A diagnostic key check needs an answer. Adapters otherwise interpret some error responses as refusals.
const diagnostic = new AsyncLocalStorage<boolean>();
export function withKeyProbe<T>(run: () => Promise<T>) {
  return diagnostic.run(true, run);
}

export const REFUSED_HOST = "That address cannot be reached from here: it is not a public https address.";

export async function socialRequest(req: SocialRequest): Promise<SocialResponse> {
  // A practice install's process asks no network.
  if (practiceGuardOn()) throw new SocialError("refused", PRACTICE_INSTALL_WORDS);
  let url: URL;
  try {
    url = new URL(req.url);
  } catch {
    throw new SocialError("refused", "That is not an address.");
  }
  if (url.protocol !== "https:" || url.username || url.password) throw new SocialError("refused", REFUSED_HOST);
  if (req.allow && !req.allow.includes(url.origin)) throw new SocialError("refused", REFUSED_HOST);
  if (!(await precheck(url.hostname))) throw new SocialError("transient", REFUSED_HOST);
  // Inside a send, no request outlives the send's own deadline.
  const left = sendTimeLeft();
  if (left !== null && left <= 0) throw new SocialError("transient", "The send ran out of time before this call.");
  const limit = req.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const answer = await transport({ ...req, url: url.toString(), timeoutMs: left === null ? limit : Math.max(1, Math.min(limit, left)) });
  if (diagnostic.getStore() && (answer.status >= 500 || answer.status === 408 || answer.status === 429)) {
    throw new SocialError("transient", "The key check could not finish.");
  }
  return answer;
}

export const JSON_HEADERS = { "content-type": "application/json" } as const;
