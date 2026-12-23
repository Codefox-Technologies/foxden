import dns from "node:dns";
import net from "node:net";
import { syncBuiltinESMExports } from "node:module";
import { practiceInstall } from "@/lib/config/env";

/**
 * The practice guard: in a practice install (any of `PRACTICE_SWITCHES` set) the app, the worker and the sender
 * refuse every outward connection that is not to their own database or a connected Foxden Admin. It is held at the
 * lowest layers a Node process has (`fetch`, every `dns` lookup and resolve, `net.Socket.prototype.connect`),
 * which TLS, http, undici, SMTP and IMAP clients all reach. A real install patches nothing.
 */

export const PRACTICE_INSTALL_WORDS = "This is a practice install: it reaches no network, platform or service outside this box.";

export class PracticeInstallError extends Error {
  readonly code = "EPRACTICE";
  constructor(readonly target: string) {
    super(`${PRACTICE_INSTALL_WORDS} (${target} was not asked.)`);
    this.name = "PracticeInstallError";
  }
}

export interface Refusal {
  kind: "fetch" | "lookup" | "connect";
  target: string;
  from: string;
  at: Date;
}

export const REFUSED: Refusal[] = [];

interface Installed {
  allowed: Set<string>;
  log: (line: string) => void;
  undo: Array<() => void>;
}
let installed: Installed | null = null;

export const practiceGuardOn = (): boolean => installed !== null;

const hostOf = (url: string): string | null => {
  try {
    return new URL(url).hostname.replace(/^\[|\]$/g, "").toLowerCase();
  } catch {
    return null;
  }
};

/** The process's own database and, when connected, Admin. */
export function allowedHosts(e: Record<string, string | undefined> = process.env): Set<string> {
  const hosts = new Set<string>(["localhost"]);
  for (const [key, value] of Object.entries(e)) {
    if (!value) continue;
    if (/DATABASE_URL$/.test(key)) {
      const h = hostOf(value);
      if (h) hosts.add(h);
    }
  }
  if (e.CODEFOX_AUTH_FEED_SECRET) {
    for (const key of ["CODEFOX_AUTH_ORIGIN", "CODEFOX_AUTH_ISSUER"]) {
      const h = e[key] ? hostOf(e[key]!) : null;
      if (h) hosts.add(h);
    }
  }
  return hosts;
}

const isLoopback = (host: string): boolean => {
  const h = host.replace(/^\[|\]$/g, "").toLowerCase();
  if (h === "localhost" || h.endsWith(".localhost") || h === "::1" || h === "0:0:0:0:0:0:0:1") return true;
  if (net.isIPv4(h)) return h.startsWith("127.");
  if (h.startsWith("::ffff:")) return h.slice(7).startsWith("127.");
  return false;
};

export function allowedHost(host: string | null | undefined): boolean {
  if (!installed) return true;
  if (!host) return true;
  const h = host.replace(/^\[|\]$/g, "").toLowerCase();
  return isLoopback(h) || installed.allowed.has(h);
}

function whereFrom(): string {
  const frames = (new Error().stack ?? "").split("\n").slice(1).map((l) => l.trim());
  const outside = frames.filter((l) => /:\d+:\d+\)?$/.test(l) && !/practice-guard[/\\]guard\.[cm]?[jt]s:/.test(l) && !l.includes("node:"));
  const own = outside.filter((l) => !l.includes("node_modules"));
  return (own.length ? own : outside).slice(0, 3).join(" < ") || "unknown";
}

function refuse(kind: Refusal["kind"], target: string): PracticeInstallError {
  const from = whereFrom();
  REFUSED.push({ kind, target, from, at: new Date() });
  if (REFUSED.length > 500) REFUSED.splice(0, REFUSED.length - 500);
  installed?.log(`[practice guard] refused ${kind} to ${target} from ${from}`);
  return new PracticeInstallError(target);
}

type AnyFn = (...args: never[]) => unknown;
function patch<T extends object>(obj: T, name: string, make: (orig: AnyFn) => AnyFn, undo: Array<() => void>): void {
  const target = obj as Record<string, unknown>;
  const orig = target[name];
  if (typeof orig !== "function") return;
  target[name] = make(orig as AnyFn);
  undo.push(() => {
    target[name] = orig;
  });
}

const RESOLVES = ["resolve", "resolve4", "resolve6", "resolveAny", "resolveCaa", "resolveCname", "resolveMx", "resolveNaptr", "resolveNs", "resolvePtr", "resolveSoa", "resolveSrv", "resolveTxt", "reverse"] as const;

/** The host and port a `net.Socket.prototype.connect` call names, or null for a local socket path. */
function connectTarget(args: unknown[]): { host: string; port: string } | null {
  let first = args[0];
  if (Array.isArray(first)) first = first[0];
  if (first && typeof first === "object") {
    const o = first as { path?: string; host?: string; port?: number | string };
    if (o.path) return null;
    return { host: o.host ?? "localhost", port: String(o.port ?? "") };
  }
  if (typeof first === "string" && !/^\d+$/.test(first)) return null;
  return { host: typeof args[1] === "string" ? args[1] : "localhost", port: String(first ?? "") };
}

/** Idempotent. Answers a function that takes it off again. */
export function installPracticeGuard(opts: { allow?: Iterable<string>; log?: (line: string) => void } = {}): () => void {
  if (installed) return uninstallPracticeGuard;
  const undo: Array<() => void> = [];
  installed = { allowed: new Set([...(opts.allow ?? allowedHosts())].map((h) => h.toLowerCase())), log: opts.log ?? ((line) => console.error(line)), undo };

  // Refused before any name is looked up.
  const realFetch = globalThis.fetch;
  if (typeof realFetch === "function") {
    const guarded: typeof fetch = (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : (input as Request).url;
      const host = hostOf(url);
      if (!allowedHost(host)) return Promise.reject(refuse("fetch", url.split("?")[0]!));
      return realFetch(input, init);
    };
    globalThis.fetch = guarded;
    undo.push(() => {
      globalThis.fetch = realFetch;
    });
  }

  // Through the callback API, the promise API and each Resolver.
  patch(dns, "lookup", (orig) => ((host: string, ...rest: unknown[]) => {
    if (allowedHost(host)) return (orig as (...a: unknown[]) => unknown)(host, ...rest);
    const cb = rest.find((r) => typeof r === "function") as ((err: Error) => void) | undefined;
    const err = refuse("lookup", host);
    if (cb) process.nextTick(() => cb(err));
  }) as AnyFn, undo);
  patch(dns.promises, "lookup", (orig) => ((host: string, ...rest: unknown[]) => (allowedHost(host) ? (orig as (...a: unknown[]) => unknown)(host, ...rest) : Promise.reject(refuse("lookup", host)))) as AnyFn, undo);
  for (const name of RESOLVES) {
    patch(dns, name, (orig) => ((host: string, ...rest: unknown[]) => {
      if (allowedHost(host)) return (orig as (...a: unknown[]) => unknown)(host, ...rest);
      const cb = rest.find((r) => typeof r === "function") as ((err: Error) => void) | undefined;
      const err = refuse("lookup", host);
      if (cb) process.nextTick(() => cb(err));
    }) as AnyFn, undo);
    patch(dns.promises, name, (orig) => ((host: string, ...rest: unknown[]) => (allowedHost(host) ? (orig as (...a: unknown[]) => unknown)(host, ...rest) : Promise.reject(refuse("lookup", host)))) as AnyFn, undo);
    patch(dns.Resolver.prototype, name, (orig) => function (this: unknown, host: string, ...rest: unknown[]) {
      if (allowedHost(host)) return (orig as (...a: unknown[]) => unknown).call(this, host, ...rest);
      const cb = rest.find((r) => typeof r === "function") as ((err: Error) => void) | undefined;
      const err = refuse("lookup", host);
      if (cb) process.nextTick(() => cb(err));
    } as AnyFn, undo);
    patch(dns.promises.Resolver.prototype, name, (orig) => function (this: unknown, host: string, ...rest: unknown[]) {
      return allowedHost(host) ? (orig as (...a: unknown[]) => unknown).call(this, host, ...rest) : Promise.reject(refuse("lookup", host));
    } as AnyFn, undo);
  }

  // TLS sockets are net sockets. A refused one is destroyed before it dials.
  patch(net.Socket.prototype, "connect", (orig) => function (this: net.Socket, ...args: unknown[]) {
    const to = connectTarget(args);
    if (!to || allowedHost(to.host)) return (orig as (...a: unknown[]) => unknown).apply(this, args);
    const err = refuse("connect", `${to.host}:${to.port}`);
    process.nextTick(() => this.destroy(err));
    return this;
  } as AnyFn, undo);

  // ESM's named imports of the built-ins (`import { lookup } from "node:dns/promises"`) see the guarded functions too.
  syncBuiltinESMExports();
  installed.log(`[practice guard] on: this practice install reaches only ${[...installed.allowed].sort().join(", ")} and this box itself`);
  return uninstallPracticeGuard;
}

export function uninstallPracticeGuard(): void {
  if (!installed) return;
  for (const u of installed.undo.reverse()) u();
  installed = null;
  syncBuiltinESMExports();
}

export function bootPracticeGuard(e: Record<string, string | undefined> = process.env): boolean {
  if (!practiceInstall(e)) return false;
  installPracticeGuard({ allow: allowedHosts(e) });
  return true;
}
