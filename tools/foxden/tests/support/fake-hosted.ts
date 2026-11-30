/**
 * Admin's hosted-name service as `fetch` sees it, for tests that
 * must never reach the network: it answers claim, verify and release from a script, and records every request —
 * method, path, body, and whether a bearer rode along.
 */
import type { FetchLike } from "../../src/adapters/issuer.ts";

export const ISSUER = "https://admin.test";
export const TOKEN_PATH = "/.well-known/foxden-hosted/tok_0123456789abcdefXYZ";
export const BODY = "body_0123456789abcdefghijklmnopqrstuv";
export const SECRET = "rs_SENTINEL_release_0123456789abcdef";

export interface Answer {
  status: number;
  body?: unknown;
}

export interface HostedCall {
  method: string;
  path: string;
  body: unknown;
  authorization: string | null;
  redirect: string | undefined;
}

export interface FakeHosted {
  fetch: FetchLike;
  calls: HostedCall[];
}

/** A service that gives `<name>-k7qa.hosted.codefox.ai` for whatever it is asked, unless a route is scripted
 * otherwise; `unreachable` makes every request throw, as a dead network does. `giving` is what it answers when asked
 * whether it gives names out (`GET /api/cli/hosted-names`, Admin's `{ giving }`): yes unless scripted. */
export function fakeHosted(script: { claim?: Answer; verify?: Answer; release?: Answer | Answer[]; unreachable?: boolean; giving?: boolean } = {}): FakeHosted {
  const calls: HostedCall[] = [];
  const releases = Array.isArray(script.release) ? [...script.release] : script.release ? [script.release] : [];
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const sent = typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : null;
    calls.push({ method: init?.method ?? "GET", path: url.pathname, body: sent, authorization: headers.Authorization ?? null, redirect: init?.redirect });
    if (script.unreachable) throw new TypeError("fetch failed");
    const reply = (a: Answer) => new Response(a.body === undefined ? "" : typeof a.body === "string" ? a.body : JSON.stringify(a.body), { status: a.status, headers: { "Content-Type": "application/json" } });
    const ask = (sent ?? {}) as { name?: string; ipv4?: string };
    const label = `${ask.name ?? "foxden-server"}-k7qa`;
    if ((init?.method ?? "GET") === "GET" && url.pathname === "/api/cli/hosted-names") {
      return reply({ status: 200, body: { giving: script.giving ?? true } });
    }
    if (init?.method === "POST" && url.pathname === "/api/cli/hosted-names") {
      return reply(
        script.claim ?? {
          status: 201,
          body: {
            id: "hn_test1",
            label,
            fqdn: `${label}.hosted.codefox.ai`,
            challenge: { path: TOKEN_PATH, body: BODY },
            expiresAt: "2026-10-02T17:20:00.000Z",
          },
        },
      );
    }
    if (init?.method === "POST" && /^\/api\/cli\/hosted-names\/[^/]+\/verify$/.test(url.pathname)) {
      const claimed = calls.find((c) => c.path === "/api/cli/hosted-names")?.body as { name?: string; ipv4?: string } | undefined;
      const name = `${claimed?.name ?? "foxden-server"}-k7qa`;
      return reply(script.verify ?? { status: 200, body: { label: name, fqdn: `${name}.hosted.codefox.ai`, ipv4: claimed?.ipv4 ?? "203.0.113.7", releaseSecret: SECRET } });
    }
    if (init?.method === "DELETE" && url.pathname.startsWith("/api/cli/hosted-names/")) {
      return reply(releases.shift() ?? { status: 200, body: { released: true } });
    }
    return reply({ status: 404, body: { error: "not_found", message: "no such route" } });
  }) as unknown as FetchLike;
  return { fetch, calls };
}

/** A resolver that answers `ip` for every name, and counts how often it was asked (and what). */
export function resolvingTo(ip: string | null): { resolve: (name: string) => Promise<string[] | null>; asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    resolve: async (name) => {
      asked.push(name);
      return ip === null ? null : [ip];
    },
  };
}
