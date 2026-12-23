import type { DbOrTx } from "@/db/client";
import { CSV_FIELD_LABELS, CsvImportError, guessMapping, importContactRecords, parseCsv, type CsvField } from "@/modules/capture/csv";
import { importColumns } from "@/modules/capture/record-csv";
import { defaultPipeline } from "@/modules/pipelines/service";
import { findPartnerByContact } from "./repository";
import { createPartner } from "./service";
import { optionList } from "@/modules/settings/option-lists";

/** -1 when none matches. `skip` excludes columns another field has already claimed. */
function colIdx(headers: string[], re: RegExp, skip: readonly number[] = []): number {
  return headers.findIndex((h, i) => !skip.includes(i) && re.test(h.trim().toLowerCase()));
}

interface PartnerColumns {
  name: number;
  kind: number;
  commission: number;
  nature: number;
  region: number;
  startDate: number;
  paymentRef: number;
  paymentNotes: number;
}

/**
 * `name` is matched first and its column kept out of the `nature` search, because "Partnership name"
 * matches both. Keep the patterns loose: these match spreadsheets people wrote, where "Commission",
 * "Commission %" and "commission_pct" all mean one column.
 */
export function partnerColumns(headers: string[]): PartnerColumns {
  const name = colIdx(headers, /partnership[_ ]?name|partner[_ ]?name/);
  return {
    name,
    kind: colIdx(headers, /kind|partner[_ ]?type/),
    commission: colIdx(headers, /commission/),
    // "Partnership nature" is a real header, so `partnership` stays and the name column is excluded instead.
    nature: colIdx(headers, /nature|partnership|description/, name >= 0 ? [name] : []),
    region: colIdx(headers, /region|location|country/),
    startDate: colIdx(headers, /start[_ ]?date/),
    paymentRef: colIdx(headers, /payment[_ ]?ref/),
    paymentNotes: colIdx(headers, /payment[_ ]?note/),
  };
}

/**
 * One contact keeps one Partner per brand, so re-importing a list skips people who already have one
 * (counted as `deduped`).
 */
export async function commitPartnersImport(
  tx: DbOrTx,
  headers: string[],
  rows: string[][],
  mapping: CsvField[],
  brandId: string,
  actorUserId: string,
): Promise<{ created: number; skipped: number; deduped: number }> {
  const kinds = new Map<string, string>();
  for (const k of (await optionList(tx, "partner_kind")).filter((k) => k.active)) {
    kinds.set(k.key, k.key);
    kinds.set(k.label.toLowerCase(), k.key);
  }
  const {
    name: nameCol,
    kind: kindCol,
    commission: commissionCol,
    nature: natureCol,
    region: regionCol,
    startDate: startDateCol,
    paymentRef: paymentRefCol,
    paymentNotes: paymentNotesCol,
  } = partnerColumns(headers);

  return importContactRecords(tx, rows, mapping, actorUserId, {
    exists: (contactId) => findPartnerByContact(tx, contactId, brandId),
    create: async ({ contactId, companyId }, parsed, row) => {
      const name =
        (nameCol >= 0 ? (row[nameCol] ?? "").trim() : "") ||
        parsed.companyName ||
        `${parsed.firstName} ${parsed.lastName ?? ""}`.trim();

      const commissionRaw =
        commissionCol >= 0 ? (row[commissionCol] ?? "").replace(/[%\s]/g, "").trim() : "";
      const commissionPct =
        commissionRaw &&
        !Number.isNaN(Number(commissionRaw)) &&
        Number(commissionRaw) >= 0 &&
        Number(commissionRaw) <= 100
          ? commissionRaw
          : null;

      const kindRaw = kindCol >= 0 ? (row[kindCol] ?? "").trim().toLowerCase() : "";
      // By its key or its name; anything else is the default kind.
      const kind = kinds.get(kindRaw);

      await createPartner(tx, {
        contactId,
        companyId,
        brandId,
        ownerId: actorUserId,
        name,
        kind,
        partnershipNature: natureCol >= 0 ? (row[natureCol] ?? "").trim() || null : null,
        commissionPct,
        location: regionCol >= 0 ? (row[regionCol] ?? "").trim() || null : null,
        startDate: startDateCol >= 0 ? (row[startDateCol] ?? "").trim() || null : null,
        paymentReference: paymentRefCol >= 0 ? (row[paymentRefCol] ?? "").trim() || null : null,
        paymentNotes: paymentNotesCol >= 0 ? (row[paymentNotesCol] ?? "").trim() || null : null,
        actorUserId,
      });
    },
  });
}

/** Into the default pipeline's brand. */
export async function importPartnersCsv(
  tx: DbOrTx,
  text: string,
  actorUserId: string,
  opts: { mapping?: Readonly<Record<string, string>> | readonly string[] } = {},
) {
  const rows = parseCsv(text);
  if (rows.length < 2) throw new CsvImportError("The CSV needs a header row and at least one data row.");
  const pipeline = await defaultPipeline(tx);
  if (!pipeline) throw new CsvImportError("No default pipeline configured.");
  const headers = rows[0]!;
  const columns = importColumns(headers, guessMapping(headers), opts.mapping, Object.keys(CSV_FIELD_LABELS) as CsvField[], []) as CsvField[];
  return commitPartnersImport(tx, headers, rows.slice(1), columns, pipeline.brandId, actorUserId);
}
