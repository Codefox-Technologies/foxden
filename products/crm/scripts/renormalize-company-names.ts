/**
 * Re-derive every stored company dedup key from its raw name. Run once after `normalizeCompanyName`
 * changes, and only then: changing the function does not repair the column.
 *
 *   set -a && . ./.env && set +a
 *   npx tsx scripts/renormalize-company-names.ts           # dry run, prints a plan
 *   npx tsx scripts/renormalize-company-names.ts --apply   # writes
 *
 * Collisions are reported, never resolved: `normalized_name` has no unique index, so nothing else would
 * say so, and merging companies is a person's decision (`merge_companies`).
 * `acquisition_prospect_companies.identity_key` is deliberately not re-derived: it is unique, so re-keying
 * it would trade a stale key for a failed insert.
 */
import { eq, isNotNull } from "drizzle-orm";
import { db } from "@/db/client";
import { acquisitionProspectCompanies, companies, companyAliases } from "@/db/schema";
import { normalizeCompanyName } from "@/common/normalize";

interface Change {
  id: string;
  label: string;
  from: string | null;
  to: string | null;
}

function collide(changes: Change[], staying: Map<string, string>) {
  const claimed = new Map<string, string>();
  const safe: Change[] = [];
  const collisions: { change: Change; heldBy: string }[] = [];
  for (const change of changes) {
    if (!change.to) {
      safe.push(change); // clearing a key never collides
      continue;
    }
    const heldBy = staying.get(change.to) ?? claimed.get(change.to);
    if (heldBy) {
      collisions.push({ change, heldBy });
      continue;
    }
    claimed.set(change.to, change.id);
    safe.push(change);
  }
  return { safe, collisions };
}

function report(title: string, safe: Change[], collisions: { change: Change; heldBy: string }[]) {
  console.log(`\n## ${title}`);
  for (const c of safe) {
    console.log(`  ${c.id} ${c.label}: ${c.from ?? "(none)"} -> ${c.to ?? "(none)"}`);
  }
  for (const { change, heldBy } of collisions) {
    console.log(
      `  COLLISION ${change.id} ${change.label}: ${change.from ?? "(none)"} -> ${change.to} already held by ${heldBy} — these two are the same company, merge them by hand`,
    );
  }
}

async function main() {
  const apply = process.argv.includes("--apply");
  console.log(apply ? "mode: APPLY" : "mode: dry run (pass --apply to write)");

  const companyRows = await db
    .select({ id: companies.id, name: companies.name, stored: companies.normalizedName })
    .from(companies);
  const companyChanges: Change[] = [];
  for (const row of companyRows) {
    const next = normalizeCompanyName(row.name);
    if (next === row.stored) continue;
    companyChanges.push({ id: row.id, label: row.name, from: row.stored, to: next });
  }
  const companyStaying = new Map<string, string>();
  for (const row of companyRows) {
    if (row.stored && !companyChanges.some((c) => c.id === row.id)) companyStaying.set(row.stored, row.id);
  }
  const company = collide(companyChanges, companyStaying);
  report(`companies (${companyRows.length} scanned)`, company.safe, company.collisions);

  const aliasRows = await db
    .select({ id: companyAliases.id, alias: companyAliases.alias, companyId: companyAliases.companyId })
    .from(companyAliases);
  const aliasChanges: Change[] = [];
  for (const row of aliasRows) {
    const next = normalizeCompanyName(row.alias);
    if (next === row.alias) continue;
    aliasChanges.push({ id: row.id, label: `-> ${row.companyId}`, from: row.alias, to: next });
  }
  // An alias is unique on (alias, company), so two on one key only clash when they point at the same
  // company, and then the second is redundant.
  const aliasStaying = new Map<string, string>();
  for (const row of aliasRows) {
    if (!aliasChanges.some((c) => c.id === row.id)) aliasStaying.set(`${row.alias}::${row.companyId}`, row.id);
  }
  const alias = collide(
    aliasChanges.map((c) => ({ ...c, to: c.to ? `${c.to}::${aliasRows.find((r) => r.id === c.id)!.companyId}` : null })),
    aliasStaying,
  );
  report(`company aliases (${aliasRows.length} scanned)`, alias.safe, alias.collisions);

  const prospectRows = await db
    .select({
      id: acquisitionProspectCompanies.id,
      name: acquisitionProspectCompanies.displayName,
      stored: acquisitionProspectCompanies.normalizedName,
    })
    .from(acquisitionProspectCompanies)
    .where(isNotNull(acquisitionProspectCompanies.displayName));
  const prospectChanges: Change[] = [];
  for (const row of prospectRows) {
    const next = normalizeCompanyName(row.name);
    // The column is NOT NULL; a name that normalizes to nothing keeps what it has.
    if (!next || next === row.stored) continue;
    prospectChanges.push({ id: row.id, label: row.name, from: row.stored, to: next });
  }
  report(`prospect companies (${prospectRows.length} scanned)`, prospectChanges, []);

  if (apply) {
    for (const c of company.safe) {
      await db.update(companies).set({ normalizedName: c.to }).where(eq(companies.id, c.id));
    }
    for (const c of alias.safe) {
      // The key carried the company id for the collision check; strip it back off.
      const value = c.to!.split("::")[0]!;
      await db.update(companyAliases).set({ alias: value }).where(eq(companyAliases.id, c.id));
    }
    for (const c of prospectChanges) {
      await db
        .update(acquisitionProspectCompanies)
        .set({ normalizedName: c.to! })
        .where(eq(acquisitionProspectCompanies.id, c.id));
    }
  }

  const collisions = company.collisions.length + alias.collisions.length;
  console.log(
    `\n${company.safe.length + alias.safe.length + prospectChanges.length} ${apply ? "updated" : "would change"}, ${collisions} collision(s).`,
  );
  if (collisions > 0) {
    console.log(
      "Collisions are duplicate pairs the old key was hiding. Review each in the UI (Companies -> Duplicates) or via the `list_duplicate_companies` MCP tool, then merge with `merge_companies`.",
    );
  }
}

main().then(
  () => process.exit(0),
  (e) => {
    console.error(e);
    process.exit(1);
  },
);
