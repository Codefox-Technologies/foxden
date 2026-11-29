/**
 * Loads past calls from Arctic, from the box, as an admin (H3; lib/brain/listen/load.ts):
 *
 *   node --import tsx scripts/load-past-calls.ts --as <admin address> [--since YYYY-MM-DD]   counts: nothing is sent
 *   node --import tsx scripts/load-past-calls.ts --as <admin address> --start <load id>      starts that count
 *   node --import tsx scripts/load-past-calls.ts --as <admin address> --stop                 stops a running load
 *   node --import tsx scripts/load-past-calls.ts --as <admin address> --status               the latest load
 *
 * The same functions as Settings, Brain and `load_past_calls`: a count first (the dry run), then a start that names
 * it, so nothing is sent without its number being printed first. Once started, the delivery lane sends it on a page at
 * a time; this script only starts it. Needs the app's environment (DATABASE_URL, LIBRARY_ARCTIC_SECRET, Arctic's
 * origin).
 */
import { parseArgs } from "node:util";
import { countPastCalls, latestLoad, startLoad, stopLoad, type LoadView } from "@/lib/brain/listen/load";
import { closeDb, getDb } from "@/lib/db/client";
import { operator } from "@/lib/import/operator";

const shown = (l: LoadView | null) => (l ? { load_id: l.id, status: l.status, since: l.since, calls: l.calls, total: l.total, sent: l.sent, runs: l.pages, reason: l.reason } : null);

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { as: { type: "string" }, since: { type: "string" }, start: { type: "string" }, stop: { type: "boolean" }, status: { type: "boolean" } } });
  const admin = await operator(getDb(), values.as);
  if (values.status) return void console.log(JSON.stringify(shown(await latestLoad(getDb(), admin.organisationId)), null, 2));
  if (values.stop) return void console.log(JSON.stringify(shown(await stopLoad(getDb(), admin)), null, 2));
  if (values.start) return void console.log(JSON.stringify(shown(await startLoad(getDb(), admin, values.start)), null, 2));
  const counted = await countPastCalls(getDb(), admin, values.since?.trim() || null);
  console.log(JSON.stringify(shown(counted), null, 2));
  console.log(`Arctic would send ${counted.total} call(s). Nothing was sent. To send them: --start ${counted.id}`);
}

main()
  .then(closeDb)
  .catch(async (e) => {
    console.error(e instanceof Error ? e.message : e);
    await closeDb();
    process.exit(1);
  });
