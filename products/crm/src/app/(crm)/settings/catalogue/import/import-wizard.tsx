"use client";

import { useState } from "react";
import { PRODUCT_CSV_FIELD_LABELS } from "@/modules/products/csv-fields";
import { CsvImportDone, CsvImportWizard } from "@/components/csv-import";
import {
  commitProductCsvAction,
  previewProductCsvAction,
  remapProductCsvAction,
} from "../actions";
import { Select } from "@brand/react/controls";

interface ImportPriceListOption {
  id: string;
  name: string;
  currency: string;
  isDefault: boolean;
}

/**
 * The shared CSV wizard, plus the one thing the catalogue adds: the price-list
 * picker. A price only means something against a list, so mapping a price
 * column without choosing one is refused by the service rather than imported
 * half way.
 */
export function ProductImportWizard({ priceLists }: { priceLists: ImportPriceListOption[] }) {
  const [priceListId, setPriceListId] = useState(
    priceLists.find((l) => l.isDefault)?.id ?? priceLists[0]?.id ?? "",
  );

  return (
    <CsvImportWizard
      fieldLabels={PRODUCT_CSV_FIELD_LABELS}
      previewAction={previewProductCsvAction}
      remapAction={remapProductCsvAction}
      commitAction={(csvText, mapping) => commitProductCsvAction(csvText, mapping, priceListId)}
      exampleHref="/products-example.csv"
      guide={[
        { label: "What each row needs", text: "A name or a code (a code alone becomes the name). Description, unit and price are read when mapped." },
        {
          label: "A product you already have",
          text: "A row with a product's code (or, without a code, its exact name) updates that product: name, description and unit only fill blanks, and a price replaces the chosen list's.",
        },
      ]}
      columns={[
        { header: "Code", cell: (r) => r.input.sku ?? "—" },
        { header: "Name", primary: true, cell: (r) => r.input.name },
        { header: "Unit", cell: (r) => r.input.unit ?? "—" },
        { header: "Price", cell: (r) => r.input.price ?? "—" },
      ]}
      knownLabel={(r) => (r.willUpdate ? "already in the catalogue" : null)}
      knownTitle="Already in the catalogue"
      mappingExtra={(preview) =>
        preview.mapping.includes("price") ? (
          <div className="mt-4 rounded-xl border border-border bg-[var(--fx-surface)] p-4">
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-muted-foreground">
                Put these prices on
              </span>
              <Select
                value={priceListId}
                onChange={(e) => setPriceListId(e.target.value)}
                className="fx-input-sm w-full max-w-72"
              >
                <option value="">— choose a price list —</option>
                {priceLists.map((list) => (
                  <option key={list.id} value={list.id}>
                    {list.name} ({list.currency})
                  </option>
                ))}
              </Select>
            </label>
            <p className="mt-2 text-xs text-muted-foreground/70">
              Prices overwrite what the list holds today; that is how a price rise arrives.
              Names, descriptions and units only fill blanks, so a re-import cannot rewrite the
              catalogue by hand.
            </p>
          </div>
        ) : null
      }
      done={(res) => (
        <CsvImportDone
          summary={`${res.priced} ${res.priced === 1 ? "price" : "prices"} set on the chosen list.`}
          counts={[
            { label: "Added", value: res.created },
            { label: "Already in the catalogue", value: res.updated },
            { label: "Skipped", value: res.skipped, tone: "warning" },
          ]}
          links={[{ href: "/settings/catalogue", label: "Back to the catalogue" }]}
        />
      )}
    />
  );
}
