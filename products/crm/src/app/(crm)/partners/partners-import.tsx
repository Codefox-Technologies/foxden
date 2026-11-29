"use client";

import { CsvImportDone, CsvOneStepImport } from "@/components/csv-import";
import { importPartnersAction, type PartnersImportState } from "./actions";

/** Mass-import Partners from a CSV. Upload → auto-map → commit, one step. */
export function PartnersImport() {
  return (
    <CsvOneStepImport<PartnersImportState>
      action={importPartnersAction}
      exampleHref="/partners-example.csv"
      exampleNote="to see exactly which columns are read."
      guide={[
        {
          label: "What each row needs",
          text: "A name and an email or mobile for the partner's contact. Job title, company and LinkedIn URL map like any import; Partnership name, Partner type, Commission %, Nature, Region, Start date, Payment reference and Payment notes are picked up by name.",
        },
        {
          label: "Someone already in your CRM",
          text: "A person with the same email or mobile is reused rather than duplicated, and a person who is already a partner is skipped, so a file can be run twice.",
        },
      ]}
      done={(state) => (
        <CsvImportDone
          counts={[
            { label: "New partners", value: state.created },
            { label: "Already partners", value: state.deduped ?? 0 },
            { label: "Skipped, missing details", value: state.skipped ?? 0, tone: "warning" },
          ]}
          links={[{ href: "/partners", label: "View partners" }]}
        />
      )}
    />
  );
}
