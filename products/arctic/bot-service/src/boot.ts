/**
 * Process entry point.
 *
 * Exists only so settings-managed configuration is in `process.env` BEFORE
 * `config.ts` reads it — `server.ts` imports that transitively, and an ESM
 * import would be evaluated before any top-level await in the importer. A
 * dynamic import after the fetch is what orders the two.
 *
 * Deliberately the only thing between the container starting and the server:
 * keep everything else in server.ts, where it is testable.
 */
import { applyRemoteConfigAtBoot, remoteSettings } from "./remoteConfig.js";
import { retiredKeysSet } from "./retired.js";

// Before the app's settings land in process.env — see retiredKeysSet.
const stale = retiredKeysSet(process.env);
if (stale.length > 0) {
  console.warn(
    `[boot] ignoring ${stale.length} retired env key(s), delete them from .env: ${stale.join(", ")}`,
  );
}

const result = await applyRemoteConfigAtBoot();
remoteSettings.managed = result.managed;
remoteSettings.settings = result.settings;
const tries = result.attempts > 1 ? ` after ${result.attempts} attempts` : "";
if (result.applied.length > 0) {
  // Names only. Several of these are credentials.
  console.log(`[boot] applied ${result.applied.length} setting(s) from the app${tries}: ${result.applied.join(", ")}`);
} else {
  console.log(`[boot] using local environment only${tries} (${result.error ?? "nothing to apply"})`);
}
console.log(`[boot] deployment: ${result.managed ? "managed (brand layer on)" : "not managed (brand layer off)"}`);

await import("./server.js");
