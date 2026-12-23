import type { DbOrTx } from "@/db/client";
import type { SetupProduct } from "@/modules/setup/service";
import type { SuiteReadinessRow } from "@/modules/llm/readiness";
import * as copy from "./copy";
import { notify, transition, WATCH_OK } from "./service";

/**
 * Run every few minutes by the router's loop. A notice is written only when a product's state CHANGES into a
 * problem (`transition`), so an unresolved problem is told once. The very first look records without a notice,
 * or every console user would hear about everything at once.
 */

function healthState(product: SetupProduct): string {
  if (product.mirror === "unreachable" || product.mirror === "unauthorized") return "unreachable";
  const attention = product.lines.filter((l) => l.tone === "attention").map((l) => l.label).sort();
  return attention.length ? `attention:${attention.join("|")}` : WATCH_OK;
}

export async function checkSuiteHealth(dbx: DbOrTx, read: () => Promise<SetupProduct[]>): Promise<number> {
  let told = 0;
  for (const product of await read()) {
    if (product.app === "management") continue;
    const state = healthState(product);
    const before = await transition(dbx, `health:${product.app}`, state);
    if (before === undefined || before === null) continue;
    // Back from not answering: said once, so the bell's last word is not "stopped answering".
    if (before === "unreachable") {
      told += await notify(dbx, { topic: "health", kind: "product.answering", ...copy.productAnswering(product.app), href: "/products#updates" });
      continue;
    }
    if (state === WATCH_OK) continue;
    // Fixed copy only: the mirror's own words stay on the Setup page.
    const words = state === "unreachable" ? copy.productUnreachable(product.app) : copy.productNeedsAttention(product.app, product.lines.filter((l) => l.tone === "attention").length);
    told += await notify(dbx, { topic: "health", kind: state === "unreachable" ? "product.unreachable" : "product.setup_attention", ...words, href: state === "unreachable" ? "/products#updates" : "/products#to-finish" });
  }
  return told;
}

/** Leaves out the switch an owner turned off on purpose. */
function refusing(row: SuiteReadinessRow) {
  // The check's own flag, never its sentence: the words are for people and change.
  return row.checks.filter((c) => c.severity === "blocked" && !c.switchedOff);
}

function aiState(row: SuiteReadinessRow): string {
  return refusing(row).length ? "blocked" : WATCH_OK;
}

export async function checkAiGateway(dbx: DbOrTx, read: () => Promise<SuiteReadinessRow[]>): Promise<number> {
  let told = 0;
  for (const row of await read()) {
    if (row.status === "unused") continue;
    const state = aiState(row);
    const before = await transition(dbx, `ai:${row.app}`, state);
    if (before === undefined || before === null || state === WATCH_OK) continue;
    // Fixed copy only: the check's sentence (with its numbers and key names) stays on the AI gateway page.
    told += await notify(dbx, { topic: "ai", kind: "ai.refusing", ...copy.aiRefusing(row.app), href: `/usage/${row.app}` });
  }
  return told;
}
