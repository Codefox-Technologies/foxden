import type { CrmWriteLayer } from "../server";
import type { WriteCaller } from "./kit";
import { db, type DbOrTx } from "@/db/client";
import { importNotesCsv } from "@/modules/activities/notes-csv";
import { importCompaniesCsv } from "@/modules/companies/csv";
import { importContactsCsv } from "@/modules/contacts/import";
import { importDealsCsv } from "@/modules/deals/csv";
import { importPartnerLeadsCsv } from "@/modules/partner-leads/import";
import { importPartnersCsv } from "@/modules/partners/import";
import { importProductsCsv } from "@/modules/products/csv";
import { importTasksCsv } from "@/modules/tasks/csv";

/** Thrown inside the import's transaction to roll it back, carrying the tally a dry run reports. */
class DryRun {
  constructor(readonly tally: object) {}
}

/** The import in one transaction; a dry run does all of it and keeps none of it. */
async function inTransaction<R extends object>(dryRun: boolean | undefined, run: (tx: DbOrTx) => Promise<R>): Promise<R | (R & { dryRun: true })> {
  try {
    return await db.transaction(async (tx) => {
      const tally = await run(tx);
      if (dryRun) throw new DryRun(tally);
      return tally;
    });
  } catch (err) {
    if (err instanceof DryRun) return { ...err.tally, dryRun: true } as R & { dryRun: true };
    throw err;
  }
}

/** The CSV imports (FNC-529): each the screen's own entry point, in one transaction, by the key's owner. */
export function importBindings({ actorUserId, adminOnly }: WriteCaller) {
  return {
    imports: {
      importDeals: ({ csv, mapping, values, dryRun }) => inTransaction(dryRun, (tx) => importDealsCsv(tx, csv, actorUserId, { mapping, values })),
      importNotes: ({ csv, mapping, dryRun }) => inTransaction(dryRun, (tx) => importNotesCsv(tx, csv, actorUserId, { mapping })),
      importTasks: ({ csv, mapping, dryRun }) => inTransaction(dryRun, (tx) => importTasksCsv(tx, csv, actorUserId, { mapping })),
      importContacts: ({ csv, mapping, dryRun }) => inTransaction(dryRun, (tx) => importContactsCsv(tx, csv, actorUserId, { mapping })),
      importCompanies: ({ csv, mapping, dryRun }) => inTransaction(dryRun, (tx) => importCompaniesCsv(tx, csv, actorUserId, { mapping })),
      importPartners: ({ csv, mapping, dryRun }) => inTransaction(dryRun, (tx) => importPartnersCsv(tx, csv, actorUserId, { mapping })),
      importPartnerLeads: ({ csv, mapping, dryRun }) => inTransaction(dryRun, (tx) => importPartnerLeadsCsv(tx, csv, actorUserId, { mapping })),
      importProducts: ({ csv, mapping, priceListId, dryRun }) =>
        adminOnly(() => inTransaction(dryRun, (tx) => importProductsCsv(tx, csv, actorUserId, { mapping, priceListId }))),
    },
  } satisfies Partial<CrmWriteLayer>;
}
