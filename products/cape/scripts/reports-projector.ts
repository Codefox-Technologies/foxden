/**
 * The Reports projector's operator tools (stage 4a review fixes, I3 and LF-3).
 * Run with the instance's environment loaded, as the worker runs:
 *
 *   npx tsx scripts/reports-projector.ts list
 *   npx tsx scripts/reports-projector.ts quarantine <int_…> --by <admin email> --reason "<why>"
 *   npx tsx scripts/reports-projector.ts retry <int_…> --by <admin email>
 *   npx tsx scripts/reports-projector.ts restate [--client <cli_…>] --by <admin email>
 *
 * `list` shows the calls the figures do not include yet for a reason a person
 * may need to act on: failing (retrying with backoff, with the last error),
 * quarantined, or held (a late change to a slot published more than 48 h
 * before it arrived, LF-3). `quarantine` stops the projector trying a poison
 * call; `retry` puts a quarantined or failing call back in line now;
 * `restate` is LF-3's explicit run — every held call's change is applied on
 * the worker's next pass and the slots it touches are marked restated.
 *
 * Every change is written to the access log under the named admin
 * (`report.quarantine`, `report.retry`, `report.restate`), in the same
 * transaction as the change.
 */
import { parseArgs } from "node:util";
import { eq } from "drizzle-orm";
import { db, sql } from "@/lib/db/client";
import { users } from "@/lib/db/schema/auth";
import { quarantineCall, releaseHeldCalls, retryCall, unprojectedCalls } from "@/lib/reports/project";

async function admin(email: string | undefined) {
  if (!email) throw new Error("--by <admin email> is required: every change is logged under a person");
  const [user] = await db.select().from(users).where(eq(users.email, email.toLowerCase()));
  if (!user || user.role !== "admin") throw new Error(`${email} is not a manager of this instance`);
  return { userId: user.id, meta: { ip: null, userAgent: "scripts/reports-projector.ts" } };
}

async function main() {
  const { positionals, values } = parseArgs({ allowPositionals: true,
    options: { by: { type: "string" }, reason: { type: "string" }, client: { type: "string" } } });
  const [command, id] = positionals;
  switch (command) {
    case "list": {
      const calls = await unprojectedCalls();
      if (!calls.length) { console.log("Every call is projected (or waiting its turn)."); return; }
      for (const c of calls) console.log([c.interactionId, c.state, `since ${c.since.toISOString()}`,
        c.state === "failing" ? `${c.attempts} attempt(s), next ${c.nextAttemptAt?.toISOString() ?? "now"}: ${c.lastError ?? ""}` : "",
        c.state === "quarantined" ? `reason: ${c.reason}` : "",
        c.state === "held" ? `slots ${c.heldSlots?.map(s => s.toISOString()).join(", ")}` : ""].filter(Boolean).join("  "));
      return;
    }
    case "quarantine": {
      if (!id || !values.reason) throw new Error("usage: quarantine <int_…> --by <admin email> --reason \"<why>\"");
      const ok = await quarantineCall(id, values.reason, await admin(values.by));
      console.log(ok ? `${id} quarantined: the projector will not try it until 'retry'.` : `${id} is not waiting to be projected, or is already quarantined.`);
      return;
    }
    case "retry": {
      if (!id) throw new Error("usage: retry <int_…> --by <admin email>");
      const ok = await retryCall(id, await admin(values.by));
      console.log(ok ? `${id} is back in line; the worker tries it on its next pass.` : `${id} is neither quarantined nor failing.`);
      return;
    }
    case "restate": {
      const n = await releaseHeldCalls(await admin(values.by), { clientId: values.client });
      console.log(`${n} held call(s) released; the worker applies them on its next pass and marks the slots they touch restated.`);
      return;
    }
    default:
      throw new Error("usage: list | quarantine <int_…> --by <email> --reason \"<why>\" | retry <int_…> --by <email> | restate [--client <cli_…>] --by <email>");
  }
}
main().then(() => sql.end(), async error => { console.error(error instanceof Error ? error.message : String(error)); await sql.end(); process.exit(1); });
