/**
 * The readiness endpoint: `{ok:true,version}` at 200, or `{ok:false,version}` at 503. A contract:
 * - `packages/updater/update.sh` reads `version` with a sed, so it must be a top-level string in COMPACT JSON, and
 * a failure must stay non-2xx, or a bad deploy is not rolled back.
 * - `tools/foxden/src/adapters/health.ts` requires a 2xx, then reads `version` and `body.ok`.
 * A plain `Response`: this package never imports `next/server`.
 */

import { stampFields, type BuildStamp } from "../updates/build-stamp.ts";

/** Anything that throws on an unreachable database, typically a `SELECT 1`. The value is ignored. */
export type DbProbe = () => Promise<unknown>;

/** Fields a product reports beside `ok` and `version`. `ok` and `version` in it are ignored: those two are the contract. */
export type HealthFields = Record<string, unknown>;

export interface DbHealthOptions {
  /** Read once the probe has answered. A throw is a 503, and the error never reaches the body. */
  extra?: () => HealthFields | Promise<HealthFields>;
  /**
   * Readiness beyond the database: false answers 503 with the extra fields still in the body, so a healthcheck can
   * say which check failed. Unset, a probe that answers is ready.
   */
  ready?: (fields: HealthFields) => boolean;
  /** Fields beside `{ok:false,version}` when the probe or `extra` throws. The product's constants, never the error. */
  unavailable?: () => HealthFields;
  /** Its `build`, `release` and `builtAt` ride beside `version`. `extra` may override them. */
  stamp?: BuildStamp;
  /** Extra response headers (Cloud's `Cache-Control: private, no-store`). */
  headers?: HeadersInit;
}

function body(ok: boolean, version: string | null, fields: HealthFields): Record<string, unknown> {
  // `ok` and `version` first and only once: update.sh pulls `version` out with a greedy pattern.
  const { ok: _ok, version: _version, ...rest } = fields;
  return { ok, version, ...rest };
}

/** The commit the image was built from (GIT_SHA build-arg); null on a local build. */
export async function dbHealth(probe: DbProbe, version: string | null, options: DbHealthOptions = {}): Promise<Response> {
  const { extra, ready, unavailable, headers, stamp } = options;
  // HEALTH_HIDE_VERSION=1 keeps the commit off a public readiness answer. The status code is unchanged, so every
  // health gate still works.
  const shown = process.env.HEALTH_HIDE_VERSION === "1" ? null : version;
  let fields: HealthFields;
  try {
    await probe();
    fields = { ...(stamp ? stampFields(stamp) : {}), ...(extra ? await extra() : {}) };
  } catch {
    return Response.json(body(false, shown, unavailable ? unavailable() : {}), { status: 503, headers });
  }
  const ok = ready ? ready(fields) : true;
  return Response.json(body(ok, shown, fields), { status: ok ? 200 : 503, headers });
}
