/**
 * Entry point. The app's settings must be in `process.env` before `config.ts` is evaluated, and `server.ts`
 * imports it, so the server is a dynamic import after the fetch. Keep everything else in server.ts, where it
 * is testable.
 */
import { applyRemoteConfigAtBoot, remoteSettings } from "./remoteConfig.js";
import { retiredKeysSet } from "./retired.js";

// Before the app's settings land in process.env (see retiredKeysSet).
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
  // Names only: several of these are credentials.
  console.log(`[boot] applied ${result.applied.length} setting(s) from the app${tries}: ${result.applied.join(", ")}`);
} else {
  console.log(`[boot] using local environment only${tries} (${result.error ?? "nothing to apply"})`);
}
console.log(`[boot] deployment: ${result.managed ? "managed (brand layer on)" : "not managed (brand layer off)"}`);

await import("./server.js");
