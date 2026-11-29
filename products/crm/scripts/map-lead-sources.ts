/**
 * Move the lead sources already written on leads and contacts onto the
 * workspace's fixed list (Bastian's PRD, section 6).
 *
 * Once `lead_sources` is saved, nothing new can be written off the list, but
 * what was written before stays: "Sales Navigator", "LUSHA", "Lusha; mobile
 * DNC-flagged". This lists every value in use with what it would become, and
 * with `--apply` rewrites them in one transaction, one audit row per record
 * (`lead.lead_source_mapped` / `contact.lead_source_mapped`). A second run
 * finds nothing to do. How a value is matched: `modules/leads/source-mapping.ts`.
 *
 *   --mapping <file>  JSON object, a value as it is stored (any spelling of it)
 *                     → the option it becomes, by name or label:
 *                       { "sales_navigator": "LinkedIn", "website": "Inbound / Website",
 *                         "Lusha; mobile DNC-flagged": "Lusha" }
 *                     Optional: a value whose own spelling is an option needs no line.
 *   --list "<list>"   the options to map onto, as `set_setting lead_sources` takes them.
 *                     Left out, the workspace's list as it stands. Pass the list you are
 *                     about to save when the mapping runs first.
 *   --apply           write; without it, nothing is written.
 *
 * Usage (inside the app or worker container):
 *   docker compose exec app node_modules/.bin/tsx scripts/map-lead-sources.ts --mapping /tmp/map.json --list "LinkedIn, Referral, Other"
 *   docker compose exec app node_modules/.bin/tsx scripts/map-lead-sources.ts --mapping /tmp/map.json --list "LinkedIn, Referral, Other" --apply
 */
import { readFileSync } from "node:fs";
import { db, sql } from "@/db/client";
import {
  applyLeadSourceMapping,
  planLeadSourceMapping,
  type LeadSourceMove,
} from "@/modules/leads/source-mapping";
import { getSettings, parseLeadSources } from "@/modules/settings/registry";

function arg(name: string): string | undefined {
  const at = process.argv.indexOf(name);
  return at >= 0 ? process.argv[at + 1] : undefined;
}

function readMapping(file: string | undefined): Record<string, string> {
  if (!file) return {};
  const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    Array.isArray(parsed) ||
    !Object.values(parsed).every((v) => typeof v === "string")
  ) {
    throw new Error(`${file} must be one JSON object of "stored value": "option" pairs.`);
  }
  return parsed as Record<string, string>;
}

const BECOMES: Record<LeadSourceMove["how"], (to: string | null | undefined) => string> = {
  unchanged: (to) => `${to} (already an option)`,
  list: (to) => `${to} (its own spelling)`,
  mapping: (to) => `${to} (mapping)`,
  blank: () => "(none), nothing to keep",
  unmapped: () => "NOT MAPPED, left as it is",
};

async function main() {
  const apply = process.argv.includes("--apply");
  const mapping = readMapping(arg("--mapping"));
  const listArg = arg("--list");
  const list = listArg === undefined ? (await getSettings(db)).leadSources : parseLeadSources(listArg);
  console.log(apply ? "mode: APPLY" : "mode: dry run (pass --apply to write)");
  console.log(`options: ${list.join(", ")}\n`);

  await db.transaction(async (tx) => {
    const { moves, unusedKeys } = await planLeadSourceMapping(tx, { mapping, list });
    console.log(`${"leads".padStart(6)} ${"contacts".padStart(8)}  stored as -> becomes`);
    for (const m of moves) {
      console.log(`${String(m.leads).padStart(6)} ${String(m.contacts).padStart(8)}  "${m.from}" -> ${BECOMES[m.how](m.to)}`);
    }
    const moving = moves.filter((m) => m.to !== undefined && m.how !== "unchanged");
    const left = moves.filter((m) => m.how === "unmapped");
    const total = (ms: LeadSourceMove[], kind: "leads" | "contacts") => ms.reduce((n, m) => n + m[kind], 0);
    console.log(
      `\n${apply ? "Rewriting" : "Would rewrite"} ${total(moving, "leads")} leads and ${total(moving, "contacts")} contacts.`,
    );
    if (left.length > 0) {
      console.log(
        `${total(left, "leads")} leads and ${total(left, "contacts")} contacts keep a source that is not an option: add those values to the mapping to move them.`,
      );
    }
    if (unusedKeys.length > 0) console.log(`Mapping entries that matched nothing: ${unusedKeys.map((k) => `"${k}"`).join(", ")}.`);
    if (!apply) return;
    const written = await applyLeadSourceMapping(tx, moves);
    console.log(`Done: ${written.leads} leads and ${written.contacts} contacts rewritten, each audited.`);
  });
}

main().then(
  async () => {
    await sql.end({ timeout: 5 });
    process.exit(0);
  },
  (e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  },
);
