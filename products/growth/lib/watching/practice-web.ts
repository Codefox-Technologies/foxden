import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { HostVerdict, PageTransport } from "./fetch";

/**
 * The practice web (`WATCHING_FAKE_DIR`): the watcher reads every page from files in that folder and nowhere else.
 * One file a site, `<host>.json`, with each address's versions, each from an instant on. A site with no file is a
 * name that does not resolve; an address with no version yet is a 404. The guard's own rules still run first.
 */

export interface PracticePage {
  /** Until a later version's instant. */
  from: string;
  status?: number;
  headers?: Record<string, string>;
  body: string;
}

export type PracticeSitePages = Record<string, PracticePage[]>;

const safe = (host: string) => host.toLowerCase().replace(/[^a-z0-9.-]/g, "_");
const siteFile = (dir: string, host: string) => path.join(dir, `${safe(host)}.json`);

function readPracticeSite(dir: string, host: string): PracticeSitePages | null {
  const file = siteFile(dir, host);
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as PracticeSitePages) : null;
}

export const practiceHostVerdict =
  (dir: string) =>
  async (host: string): Promise<HostVerdict> =>
    readPracticeSite(dir, host) ? "public" : "not_found";

export function practiceWebTransport(dir: string, now: () => Date = () => new Date()): PageTransport {
  return async (req) => {
    const url = new URL(req.url);
    const site = readPracticeSite(dir, url.hostname);
    if (!site) throw new Error(`There is no site at ${url.hostname} on the practice web.`);
    const at = now().toISOString();
    const version = (site[`${url.pathname}${url.search}`] ?? []).filter((v) => v.from <= at).sort((a, b) => (a.from < b.from ? -1 : 1)).at(-1);
    const body = new TextEncoder().encode(version?.body ?? "Not here.");
    if (body.length > req.maxBytes && !req.truncate) throw new Error(`The answer was over ${req.maxBytes} bytes.`);
    return {
      status: version ? (version.status ?? 200) : 404,
      headers: { "content-type": url.pathname === "/robots.txt" ? "text/plain; charset=utf-8" : "text/html; charset=utf-8", ...(version?.headers ?? {}) },
      body: body.slice(0, req.maxBytes),
    };
  };
}
