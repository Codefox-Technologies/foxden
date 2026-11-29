import "server-only";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { request } from "node:http";
import type { ControlOp, ControlRead } from "./contract";

/**
 * Admin's hands on the server (product owner: every server setting and action is done on the web or
 * with the CLI, and both are the same thing). The files on the box stay the one truth and `foxden` stays the one
 * implementation; this is the client of the small control service `foxden serve` runs on the box,
 * which runs the same commands from a fixed list when Admin asks.
 *
 * Off until an operator turns it on (`foxden console on` gives this app the socket and the key). Admin never sends
 * a command line: an operation is a name and typed parameters, and the service refuses anything else. Nothing here
 * runs on a product's request path or on a page that a person without the Owner role can act on.
 */
export { CONTROL_OPS, CONTROL_READS, type ControlOp, type ControlRead } from "./contract";

export interface ControlInfo { version: string; products: string[]; reads: string[]; ops: string[] }
export interface ControlJob { id: string; op: string; state: "running" | "done" | "failed"; startedAt: string; finishedAt: string | null; result: unknown }

/** Why the service did not do what was asked: it is off, it did not answer, or it refused in its own words. */
export class ControlError extends Error {
  constructor(readonly kind: "off" | "unreachable" | "refused", message: string, readonly hints: readonly string[] = []) {
    super(message);
  }
}

/** Where the control service in Admin's own stack listens, as its compose file mounts it. */
export const CONTROL_SOCKET = "/run/foxden/control.sock";

/**
 * The key both sides derive from Admin's own secret: sha256 of the secret, a newline and a label. The service's
 * container does the same sum in its entrypoint (`tools/foxden/control/entrypoint.sh`), so there is no key to copy
 * and nothing to turn on; a test holds the two to one vector.
 */
export function controlKeyFrom(secret: string): string {
  return createHash("sha256").update(`${secret}\nfoxden-control-v1`).digest("hex");
}

/**
 * The socket and the key, or null when this server has no control service. Server actions are always on with
 * Admin (product owner): the service is a container in Admin's stack, so they are on wherever its
 * socket is. A socket and key an operator set by hand (`foxden console on`, on a box that runs the service itself)
 * still win.
 */
export function controlConfig(env: Record<string, string | undefined> = process.env, exists: (path: string) => boolean = existsSync): { socket: string; key: string } | null {
  const socket = env.FOXDEN_CONTROL_SOCKET?.trim();
  const key = env.FOXDEN_CONTROL_KEY?.trim();
  if (socket && key) return { socket, key };
  const secret = env.APP_SECRET?.trim();
  return secret && exists(CONTROL_SOCKET) ? { socket: CONTROL_SOCKET, key: controlKeyFrom(secret) } : null;
}

/** The signature the service checks: method, path, time, nonce and the body's hash, under the control key. */
export function signControl(key: string, method: string, path: string, time: string, nonce: string, body: string): string {
  const digest = createHash("sha256").update(body).digest("hex");
  return createHmac("sha256", key).update([method, path, time, nonce, digest].join("\n")).digest("hex");
}

function call(method: "GET" | "POST", path: string, body: unknown, timeoutMs: number): Promise<{ status: number; json: Record<string, unknown> }> {
  const config = controlConfig();
  if (!config) return Promise.reject(new ControlError("off", "Server actions are off on this server."));
  const text = body === undefined ? "" : JSON.stringify(body);
  const time = String(Math.floor(Date.now() / 1000));
  const nonce = randomBytes(16).toString("hex");
  return new Promise((resolve, reject) => {
    const req = request({
      socketPath: config.socket, method, path, timeout: timeoutMs,
      headers: {
        "content-type": "application/json", "content-length": Buffer.byteLength(text),
        "x-foxden-time": time, "x-foxden-nonce": nonce, "x-foxden-signature": signControl(config.key, method, path, time, nonce, text),
      },
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => {
        try {
          resolve({ status: res.statusCode ?? 0, json: JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as Record<string, unknown> });
        } catch {
          reject(new ControlError("unreachable", "The server answered with something Admin could not read."));
        }
      });
    });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", () => reject(new ControlError("unreachable", "The server's control service did not answer.")));
    req.end(text);
  });
}

async function answer(method: "GET" | "POST", path: string, body?: unknown, timeoutMs = 20_000): Promise<Record<string, unknown>> {
  const { status, json } = await call(method, path, body, timeoutMs);
  if (json.ok === true) return json;
  if (status === 401) throw new ControlError("unreachable", "The server's control service refused Admin's key. Turn server actions off and on again on the server.");
  const hints = Array.isArray(json.hints) ? json.hints.filter((hint): hint is string => typeof hint === "string") : [];
  throw new ControlError("refused", typeof json.error === "string" && json.error !== "unknown" ? json.error : "The server does not offer that yet. Update foxden on the server.", hints);
}

/** What the service offers: its version, the products on the box, and the reads and operations it knows. */
export async function controlInfo(): Promise<ControlInfo> {
  const json = await answer("GET", "/v1/info", undefined, 5_000);
  const list = (value: unknown) => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);
  return { version: String(json.version ?? ""), products: list(json.products), reads: list(json.reads), ops: list(json.ops) };
}

/** One read-only question (`foxden <command> --json` on the box): the command's own document, never a secret's value. */
export async function controlRead(name: ControlRead, product?: string): Promise<unknown> {
  const json = await answer("GET", `/v1/read/${name}${product ? `?product=${encodeURIComponent(product)}` : ""}`, undefined, 70_000);
  return json.result;
}

/** Start one operation. It runs on the box as a job that outlives this request (it may restart Admin itself). */
export async function controlStart(op: ControlOp, params: Record<string, unknown>): Promise<string> {
  const json = await answer("POST", `/v1/ops/${op}`, { params });
  return String(json.job ?? "");
}

/** How a job is doing. */
export async function controlJob(id: string): Promise<ControlJob> {
  const json = await answer("GET", `/v1/jobs/${encodeURIComponent(id)}`, undefined, 10_000);
  const job = (json.job ?? {}) as Record<string, unknown>;
  const state = job.state === "done" || job.state === "failed" ? job.state : "running";
  return { id: String(job.id ?? id), op: String(job.op ?? ""), state, startedAt: String(job.startedAt ?? ""), finishedAt: typeof job.finishedAt === "string" ? job.finishedAt : null, result: job.result ?? null };
}

/** Whether server actions can be used right now, read once per page. Never throws. */
export async function controlState(): Promise<{ state: "on"; info: ControlInfo } | { state: "off" | "unreachable"; info: null }> {
  if (!controlConfig()) return { state: "off", info: null };
  try {
    return { state: "on", info: await controlInfo() };
  } catch {
    return { state: "unreachable", info: null };
  }
}

/** A read that answers null when the service is off, unreachable or does not know it: a page still draws. */
export async function tryControlRead(name: ControlRead, product?: string): Promise<unknown> {
  try {
    return await controlRead(name, product);
  } catch (error) {
    // The page says "not known" either way; the log says why (soft-launch test: Products showed every
    // product's updates as not known while the server answered the read). The words are the client's, never a key.
    const kind = error instanceof ControlError ? error.kind : "error";
    console.error(`[server-control] read ${name}${product ? ` (${product})` : ""} failed: ${kind}: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
}

const remembered = new Map<string, { at: number; value: unknown }>();

/**
 * A read whose answer is kept for a short while, for a page many people open (Home asks about backups): the server
 * runs a command per product to answer, and a minute-old answer about last night's backup is as true as a fresh one.
 * Only a real answer is kept; a failure is asked again next time.
 */
export async function rememberedControlRead(name: ControlRead, ttlMs: number, now: number = Date.now()): Promise<unknown> {
  const kept = remembered.get(name);
  if (kept && now - kept.at < ttlMs) return kept.value;
  const value = await tryControlRead(name);
  if (value !== null) remembered.set(name, { at: now, value });
  return value;
}

/** Drop every remembered answer: a job has just ended, and what it changed must not be read from before it. */
export function forgetControlReads(): void {
  remembered.clear();
}

