/**
 * The prerequisites screen (UX plan §6 step 1, audit 11 #2): what the operator
 * needs IN HAND before the interview starts. Nothing is enforced: every row is
 * asked for again by the step that needs it: its only job is to stop someone
 * getting five questions in before discovering they have no registry token.
 * Rows are derived, never typed per product: from each asked step's declared
 * `prerequisite` (`stepsForSelection`); from a manifest's `bot-identity`
 * service (an account the install cannot create: `handover.ts` warns about the
 * same thing at the other end); and, when no box is connected, the public IP
 * the wizard cannot learn from this machine.
 * Pure: `(manifests, connected) → rows`, `(caps, rows) → lines`. The command
 * decides whether to show it (interactive, not `--yes`, not `--json`).
 */

import type { Manifest } from "../../manifest/schema.ts";
import type { Capabilities } from "../../term/capabilities.ts";
import { asciify, paint } from "../../term/render.ts";
import { stepsForSelection } from "./steps.ts";

/** Manifest service naming an account only the operator can open. */
const BOT_IDENTITY_SERVICE = "bot-identity";

/** `answered`: the steps a flag or variable already answers (a rented server's free address as `--domain`), no row
 * asks for what is already in hand. */
export function prerequisiteRows(manifests: readonly Manifest[], connected: boolean, answered: ReadonlySet<string> = new Set()): string[] {
  const rows: string[] = [];
  // What the install cannot start without; every optional extra is one closing row, since the wizard asks
  // about them as one question too (`extrasQuestion`): five "(optional)" rows read as five things to fetch.
  const extras = new Set<string>();
  for (const step of stepsForSelection(manifests)) {
    // A step that is never asked (the usual value, or one worked out from another answer) is nothing to have in hand.
    if (answered.has(step.id) || step.quiet === true) continue;
    if (step.optional) {
      if (step.plainName !== undefined) extras.add(step.plainName);
    } else if (step.id === "domain" && manifests.length > 1) {
      // A suite is one name per product under the domain: one wildcard record covers them all.
      rows.push("a web address: your own domain (one DNS record, *.your-domain, points every product at this box)");
    } else if (step.prerequisite !== undefined) rows.push(step.prerequisite);
  }
  if (!connected) {
    rows.push("this box's public IP address: what the domain's A record must point at");
  }
  for (const m of manifests) {
    const bot = (m.services ?? []).find((s) => s.id === BOT_IDENTITY_SERVICE);
    if (bot) rows.push(`${m.name}: a dedicated ${bot.label}, if hosts should not have to admit the bot as a guest (optional)`);
  }
  if (extras.size > 0) rows.push(`optional, and fine to add later: ${[...extras].join(", ")}`);
  return rows;
}

/** The screen's lines, no trailing newline; the confirm follows it. */
export function renderPrerequisites(caps: Capabilities, rows: readonly string[]): string[] {
  const box = caps.unicode ? "○" : "-";
  return [
    paint(caps, "Before you start, have these to hand:", "heading"),
    ...rows.map((row) => `  ${paint(caps, box, "dim")} ${asciify(caps, row)}`),
    paint(caps, "  Nothing is checked here; each is asked for when the install needs it.", "dim"),
  ];
}
