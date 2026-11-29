import type { DbOrTx } from "@/db/client";
import type { SetupProduct } from "@/modules/setup/service";
import type { SuiteReadinessRow } from "@/modules/llm/readiness";
import * as copy from "./copy";
import { notify, transition, WATCH_OK } from "./service";

/**
 * The bell's two looks at the suite, run every few minutes by the router's loop (`modules/suite-events/router.ts`):
 * each connected product's setup (the Setup page's own reader), and each product's AI readiness (the AI gateway
 * page's own assessment). A notice is written only when a product's state CHANGES into a problem
 * (`transition`, one row per product in `notification_watch`): an unresolved problem is told once, a product that
 * recovers is recorded calm (one that had stopped answering is told once that it is back), and its next problem is
 * told again.
 *
 * The very first look at a product records it without a notice: a problem that was already there on the day this
 * shipped is on the Setup page and the AI gateway page, and telling every console user about it at once would be
 * the noise that teaches people to turn the bell off.
 */

/** A product's setup as a state string: calm, not answering, or the labels of what needs attention, sorted. */
export function healthState(product: SetupProduct): string {
  if (product.mirror === "unreachable" || product.mirror === "unauthorized") return "unreachable";
  const attention = product.lines.filter((l) => l.tone === "attention").map((l) => l.label).sort();
  return attention.length ? `attention:${attention.join("|")}` : WATCH_OK;
}

/** Looks at every connected product's setup once. Admin's own row is the AI topic's and the Setup page's. */
export async function checkSuiteHealth(dbx: DbOrTx, read: () => Promise<SetupProduct[]>): Promise<number> {
  let told = 0;
  for (const product of await read()) {
    if (product.app === "management") continue;
    const state = healthState(product);
    const before = await transition(dbx, `health:${product.app}`, state);
    if (before === undefined || before === null) continue;
    // Back from not answering: said once, so the bell does not leave "stopped answering" as the last word.
    if (before === "unreachable") {
      told += await notify(dbx, { topic: "health", kind: "product.answering", ...copy.productAnswering(product.app), href: "/products#updates" });
      continue;
    }
    if (state === WATCH_OK) continue;
    // Fixed copy only: the mirror's own words (`unavailable`, a setup line's text) stay on the Setup page.
    const words = state === "unreachable" ? copy.productUnreachable(product.app) : copy.productNeedsAttention(product.app, product.lines.filter((l) => l.tone === "attention").length);
    told += await notify(dbx, { topic: "health", kind: state === "unreachable" ? "product.unreachable" : "product.setup_attention", ...words, href: state === "unreachable" ? "/products#updates" : "/products#to-finish" });
  }
  return told;
}

/** The checks that refuse a product's AI calls, leaving out the switch an owner turned off on purpose. */
function refusing(row: SuiteReadinessRow) {
  // The check's own flag, never its sentence: the words are for people and change.
  return row.checks.filter((c) => c.severity === "blocked" && !c.switchedOff);
}

/** A product's AI readiness as a state string. */
export function aiState(row: SuiteReadinessRow): string {
  return refusing(row).length ? "blocked" : WATCH_OK;
}

/** Looks at every product's AI readiness once. */
export async function checkAiGateway(dbx: DbOrTx, read: () => Promise<SuiteReadinessRow[]>): Promise<number> {
  let told = 0;
  for (const row of await read()) {
    if (row.status === "unused") continue;
    const state = aiState(row);
    const before = await transition(dbx, `ai:${row.app}`, state);
    if (before === undefined || before === null || state === WATCH_OK) continue;
    // Fixed copy only: the readiness check's sentence (with its numbers and key names) stays on the AI gateway page.
    told += await notify(dbx, { topic: "ai", kind: "ai.refusing", ...copy.aiRefusing(row.app), href: `/usage/${row.app}` });
  }
  return told;
}
