import http, { type IncomingMessage, type ServerResponse } from "node:http";
import type { AdmissionGate } from "@codefox/shared/jobs/drain.ts";
import { MaintenanceError, RETRY_AFTER_SECONDS } from "./index";

/**
 * Admission at the Node HTTP server's `request` event, before Next routes it, so a route added later
 * cannot forget it.
 * - GET / HEAD / OPTIONS pass untouched: a long-lived SSE stream must never hold a drain open. The writes
 * some reads make are admitted by lib/db/tx.ts.
 * - Any other method is admitted work until its response closes, so a fence never refuses a request's
 * second transaction.
 * - While the fence is up it is answered 503 with Retry-After and never reaches the app.
 */

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const INSTALLED = Symbol.for("sechura.fence.requestAdmission");

export function refuseForMaintenance(res: ServerResponse): void {
  if (res.headersSent) return void res.destroy();
  const e = new MaintenanceError();
  res.writeHead(503, {
    "content-type": "application/problem+json",
    "retry-after": String(RETRY_AFTER_SECONDS),
    "cache-control": "no-store",
  });
  res.end(JSON.stringify({ type: "about:blank", title: "Service Unavailable", status: 503, detail: e.message, code: e.code }));
}

/** `next` hands it to the app. Exported for tests. */
export function admitRequest(gate: AdmissionGate, req: IncomingMessage, res: ServerResponse, next: () => void): void {
  if (SAFE_METHODS.has((req.method ?? "GET").toUpperCase())) return next();
  void gate
    .admit(
      () =>
        new Promise<void>((resolve) => {
          // `close` follows `finish`, and also fires for a client that went away: either way nothing is left to
          // commit.
          res.once("close", resolve);
          next();
        }),
    )
    .then((r) => {
      if (!r.admitted) refuseForMaintenance(res);
    });
}

/**
 * On every http.Server of this process. Patches the prototype because Next owns its server and creates it
 * before instrumentation runs. Idempotent.
 */
export function installRequestAdmission(gate: AdmissionGate): void {
  const proto = http.Server.prototype as unknown as Record<PropertyKey, unknown> & { emit: (...a: unknown[]) => boolean };
  if (proto[INSTALLED]) return;
  const emit = proto.emit;
  proto.emit = function patchedEmit(this: http.Server, event: unknown, ...args: unknown[]): boolean {
    if (event !== "request") return emit.call(this, event, ...args);
    const [req, res] = args as [IncomingMessage, ServerResponse];
    admitRequest(gate, req, res, () => {
      emit.call(this, event, ...args);
    });
    return true;
  };
  proto[INSTALLED] = true;
}
