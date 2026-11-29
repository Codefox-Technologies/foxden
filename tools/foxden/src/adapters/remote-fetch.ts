/**
 * A `fetch` that runs on the far box. Health endpoints bind to loopback
 * (`http://127.0.0.1:3000/api/health`) and the egress check must prove *the
 * server* can reach ghcr.io, not the laptop: so with `--host` every probe
 * goes through `curl` over the runner.
 *
 * The request is handed to curl as a config file on stdin (`-K -`), not as
 * flags: a bearer token for the registry API is a header, and a header in
 * argv is a secret in the remote process list (§4.5). The response comes
 * back as the response headers (`--dump-header -`), then the body, then a
 * final `\n<status>` line from `--write-out`: which is all this shim needs
 * to build the five `Response` members the commands read (`ok`, `status`,
 * `headers`, `json()`, `text()`). The headers earn their place: the registry
 * adapter reads the manifest digest out of `docker-content-digest`, and a
 * Response without `headers` crashed `foxden init` over `--host` at the tag
 * step, after every preflight check had passed.
 *
 * Deliberately minimal: it is not a Response and does not pretend to be
 * beyond those members. The cast at the bottom is the honest one: callers
 * typed against `typeof fetch` use exactly that surface.
 */
import type { CommandRunner } from "../ports/runner.ts";

const DEFAULT_TIMEOUT_S = 10;
const STATUS_MARK = "\n__foxden_status__=";

/** curl's config-file quoting: a double-quoted value with `\`, `"` and the
 * controls escaped. The newline matters: the status marker starts with one,
 * and raw it ended the `write-out` line half-way, so curl refused the file
 * ("option -K: is unknown") and `doctor` over SSH reported an unreachable
 * registry on a box that could reach it fine. */
function cfg(key: string, value: string): string {
  const escaped = value
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\n/g, "\\n")
    .replace(/\r/g, "\\r")
    .replace(/\t/g, "\\t");
  return `${key} = "${escaped}"`;
}

function headerLines(init?: RequestInit): string[] {
  const raw = init?.headers;
  if (!raw) return [];
  const pairs: Array<[string, string]> =
    raw instanceof Headers
      ? [...raw.entries()]
      : Array.isArray(raw)
        ? raw.map(([k, v]) => [k, v] as [string, string])
        : Object.entries(raw).map(([k, v]) => [k, String(v)] as [string, string]);
  return pairs.map(([k, v]) => cfg("header", `${k}: ${v}`));
}

/** The curl config for one request: exported for the test. */
export function curlConfig(url: string, init?: RequestInit): string {
  const method = (init?.method ?? "GET").toUpperCase();
  const lines = [cfg("url", url), "silent", "show-error", `max-time = ${DEFAULT_TIMEOUT_S}`, cfg("dump-header", "-")];
  lines.push(method === "HEAD" ? "head" : cfg("request", method));
  lines.push(...headerLines(init));
  if (typeof init?.body === "string") lines.push(cfg("data-raw", init.body));
  lines.push(cfg("write-out", `${STATUS_MARK}%{http_code}`));
  return `${lines.join("\n")}\n`;
}

/** Peel the header block(s) `--dump-header -` put in front of the body. A
 * redirect or a `100 Continue` leaves more than one block; the last one is
 * the response. Output with no block at all (an older fixture, a curl that
 * wrote nothing) is all body. Exported for the test. */
export function splitHeaders(out: string): { headers: Headers; body: string } {
  const headers = new Headers();
  let rest = out;
  while (rest.startsWith("HTTP/")) {
    const end = rest.indexOf("\r\n\r\n");
    const block = end >= 0 ? rest.slice(0, end) : rest;
    rest = end >= 0 ? rest.slice(end + 4) : "";
    for (const line of block.split("\r\n").slice(1)) {
      const colon = line.indexOf(":");
      if (colon > 0) headers.set(line.slice(0, colon).trim(), line.slice(colon + 1).trim());
    }
  }
  return { headers, body: rest };
}

export function fetchVia(runner: CommandRunner): typeof fetch {
  const impl = async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const res = await runner.run(["curl", "-K", "-"], {
      stdin: curlConfig(url, init),
      timeoutMs: (DEFAULT_TIMEOUT_S + 5) * 1000,
    });
    const at = res.stdout.lastIndexOf(STATUS_MARK);
    const status = at >= 0 ? Number(res.stdout.slice(at + STATUS_MARK.length).trim()) : 0;
    if (res.code !== 0 || !Number.isFinite(status) || status === 0) {
      // fetch's own contract: a network failure rejects, it never resolves.
      throw new TypeError(`fetch failed (remote curl exit ${res.code}): ${res.stderr.trim()}`);
    }
    const { headers, body } = splitHeaders(res.stdout.slice(0, at));
    return {
      ok: status >= 200 && status < 300,
      status,
      headers,
      json: async () => JSON.parse(body) as unknown,
      text: async () => body,
    } as unknown as Response;
  };
  return impl as unknown as typeof fetch;
}
