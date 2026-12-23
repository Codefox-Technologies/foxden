import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { OutboundBlockedError, pinnedPost, resolveOutboundAddresses, type LookupFn } from "@codefox/shared/net/outbound.ts";
import { retryAfterOf } from "@codefox/shared/jobs/retry.ts";
import { env } from "@/lib/config/env";
import { newId } from "@/lib/ids";
import { PRACTICE_HOST } from "./checks";

/**
 * The one way a destination is reached: through the suite's outbound guard, with no redirect followed, ten seconds,
 * and the answer read to 4 KB at most. `DESTINATIONS_FAKE_DIR` and the tests' port are never a deploy setting.
 */

export const POST_TIMEOUT_MS = 10_000;
/** Enough for Slack's one word, never a page kept. */
export const ANSWER_MAX_BYTES = 4 * 1024;

export interface PostAnswer {
  status: number;
  /** 0 when it gave none. */
  retryAfterMs: number;
  /** At most 200 characters. */
  text: string;
}

export interface PostRequest {
  url: string;
  headers: Record<string, string>;
  body: string;
  /** A webhook must use the standard port; Slack's and Teams' own hosts do anyway. */
  requireDefaultPort: boolean;
}

/** Null when it may be posted to. */
export type VetResult = "not_public" | "unresolved" | null;

export interface DestinationTransport {
  /** Posts once; throws `OutboundBlockedError` when the guard refuses the address, any other error when nothing answered. */
  post(req: PostRequest): Promise<PostAnswer>;
  vet(url: string, requireDefaultPort: boolean): Promise<VetResult>;
}

/** The guard and the pinned post, as every real post goes. `lookup` and `allowPrivate` are the tests' seams only. */
export function guardedTransport(opts: { lookup?: LookupFn; allowPrivate?: boolean } = {}): DestinationTransport {
  const resolve = (url: string, requireDefaultPort: boolean) =>
    resolveOutboundAddresses(url, { subject: "destination", requireHttps: true, requireDefaultPort, refuseNonPublicHostnames: true, lookup: opts.lookup, allowPrivate: opts.allowPrivate });
  return {
    async vet(url, requireDefaultPort) {
      try {
        await resolve(url, requireDefaultPort);
        return null;
      } catch (err) {
        if (err instanceof OutboundBlockedError) return /did not resolve/.test(err.message) ? "unresolved" : "not_public";
        return "unresolved";
      }
    },
    async post(req) {
      const [first] = await resolve(req.url, req.requireDefaultPort);
      if (!first) throw new OutboundBlockedError("destination host did not resolve");
      const res = await pinnedPost({ url: new URL(req.url), address: first.address, headers: req.headers, body: req.body, timeoutMs: POST_TIMEOUT_MS, timeoutLabel: "destination post", maxBytes: ANSWER_MAX_BYTES });
      return { status: res.status, retryAfterMs: retryAfterOf(Number(res.headers["retry-after"]) * 1000), text: firstLine(res.body) };
    },
  };
}

const firstLine = (text: string): string => text.split(/\r?\n/, 1)[0]!.trim().slice(0, 200);

/** The practice receiver: a post to its host is written to `dir`, headers and body, and answered 200. */
function practiceTransport(dir: string, real: DestinationTransport): DestinationTransport {
  const practice = (url: string) => {
    try {
      return new URL(url).hostname === PRACTICE_HOST;
    } catch {
      return false;
    }
  };
  return {
    vet: (url, requireDefaultPort) => (practice(url) ? Promise.resolve(null) : real.vet(url, requireDefaultPort)),
    async post(req) {
      if (!practice(req.url)) return real.post(req);
      await mkdir(dir, { recursive: true });
      const file = path.join(dir, `${new Date().toISOString().replace(/[:.]/g, "-")}-${newId("dpo").slice(4, 12)}.json`);
      await writeFile(file, JSON.stringify({ to: new URL(req.url).pathname, headers: req.headers, body: req.body }, null, 2));
      return { status: 200, retryAfterMs: 0, text: "ok" };
    },
  };
}

let forTests: DestinationTransport | null = null;

/** `null` puts the real one back. */
export function setDestinationTransportForTests(transport: DestinationTransport | null): void {
  forTests = transport;
}

export const practiceOn = (): boolean => Boolean(env().DESTINATIONS_FAKE_DIR);

export function destinationTransport(): DestinationTransport {
  if (forTests) return forTests;
  const dir = env().DESTINATIONS_FAKE_DIR;
  return dir ? practiceTransport(dir, guardedTransport()) : guardedTransport();
}
