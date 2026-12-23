import "server-only";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { request } from "node:http";
import type { ControlOp, ControlRead } from "./contract";

/**
 * The client of the control service `foxden serve` runs on the box. Admin never sends a command line: an
 * operation is a name and typed parameters, and the service refuses anything else. Never on a product's
 * request path.
 */
export { CONTROL_OPS, type ControlOp, type ControlRead } from "./contract";

interface ControlInfo { version: string; products: string[]; reads: string[]; ops: string[] }
interface ControlJob { id: string; op: string; state: "running" | "done" | "failed"; startedAt: string; finishedAt: string | null; result: unknown }

export class ControlError extends Error {
  readonly kind: "off" | "unreachable" | "refused";
  readonly hints: readonly string[];
  constructor(kind: "off" | "unreachable" | "refused", message: string, hints: readonly string[] = []) {
    super(message);
    this.kind = kind;
    this.hints = hints;
  }
}

export const CONTROL_SOCKET = "/run/foxden/control.sock";

/**
 * sha256 of Admin's secret, a newline and a label. The service does the same sum in
 * `tools/foxden/control/entrypoint.sh`: keep the two equal.
 */
export function controlKeyFrom(secret: string): string {
  return createHash("sha256").update(`${secret}\nfoxden-control-v1`).digest("hex");
}

/**
 * Null when this server has no control service: it is on wherever its socket is. A socket and key set by hand
 * (`foxden console on`) win.
 */
export function controlConfig(env: Record<string, string | undefined> = process.env, exists: (path: string) => boolean = existsSync): { socket: string; key: string } | null {
  const socket = env.FOXDEN_CONTROL_SOCKET?.trim();
  const key = env.FOXDEN_CONTROL_KEY?.trim();
  if (socket && key) return { socket, key };
  const secret = env.APP_SECRET?.trim();
  return secret && exists(CONTROL_SOCKET) ? { socket: CONTROL_SOCKET, key: controlKeyFrom(secret) } : null;
}

function signControl(key: string, method: string, path: string, time: string, nonce: string, body: string): string {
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

export async function controlInfo(): Promise<ControlInfo> {
  const json = await answer("GET", "/v1/info", undefined, 5_000);
  const list = (value: unknown) => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);
  return { version: String(json.version ?? ""), products: list(json.products), reads: list(json.reads), ops: list(json.ops) };
}

/** Read-only, and never a secret's value. */
export async function controlRead(name: ControlRead, product?: string): Promise<unknown> {
  const json = await answer("GET", `/v1/read/${name}${product ? `?product=${encodeURIComponent(product)}` : ""}`, undefined, 70_000);
  return json.result;
}

/** A job that outlives this request: it may restart Admin itself. */
export async function controlStart(op: ControlOp, params: Record<string, unknown>): Promise<string> {
  const json = await answer("POST", `/v1/ops/${op}`, { params });
  return String(json.job ?? "");
}

export async function controlJob(id: string): Promise<ControlJob> {
  const json = await answer("GET", `/v1/jobs/${encodeURIComponent(id)}`, undefined, 10_000);
  const job = (json.job ?? {}) as Record<string, unknown>;
  const state = job.state === "done" || job.state === "failed" ? job.state : "running";
  return { id: String(job.id ?? id), op: String(job.op ?? ""), state, startedAt: String(job.startedAt ?? ""), finishedAt: typeof job.finishedAt === "string" ? job.finishedAt : null, result: job.result ?? null };
}

/** Read once per page. Never throws. */
export async function controlState(): Promise<{ state: "on"; info: ControlInfo } | { state: "off" | "unreachable"; info: null }> {
  if (!controlConfig()) return { state: "off", info: null };
  try {
    return { state: "on", info: await controlInfo() };
  } catch {
    return { state: "unreachable", info: null };
  }
}

/** Null when the service is off, unreachable or does not know it: a page still draws. */
export async function tryControlRead(name: ControlRead, product?: string): Promise<unknown> {
  try {
    return await controlRead(name, product);
  } catch (error) {
    // The page says "not known" either way; the log says why, in the client's words, never a key.
    const kind = error instanceof ControlError ? error.kind : "error";
    console.error(`[server-control] read ${name}${product ? ` (${product})` : ""} failed: ${kind}: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
}

const remembered = new Map<string, { at: number; value: unknown }>();

/**
 * For a page many people open: the server runs a command per product to answer. Only a real answer is kept; a
 * failure is asked again.
 */
export async function rememberedControlRead(name: ControlRead, ttlMs: number, now: number = Date.now()): Promise<unknown> {
  const kept = remembered.get(name);
  if (kept && now - kept.at < ttlMs) return kept.value;
  const value = await tryControlRead(name);
  if (value !== null) remembered.set(name, { at: now, value });
  return value;
}

/** A job has just ended, and what it changed must not be read from before it. */
export function forgetControlReads(): void {
  remembered.clear();
}

