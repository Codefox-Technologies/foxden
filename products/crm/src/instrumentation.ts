/**
 * Runs once before the server takes its first request: reads the settings so
 * the first page after a start draws dates in the instance's `date_format`,
 * the one the root layout stamps for the browser (`common/date-format.ts`),
 * and on the business clock the instance chose where the box sets none
 * (`common/time-zone.ts`, `common/phone-regions.ts`).
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    try {
      const [{ db }, { getSettings }] = await Promise.all([import("@/db/client"), import("@/modules/settings/registry")]);
      await getSettings(db);
    } catch {
      // A settings row must never take a page down, nor a database that is not up yet (a build) the server.
    }
  }
}
