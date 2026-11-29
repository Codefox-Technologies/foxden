"use client";

import { CsvImportDone, CsvOneStepImport } from "@/components/csv-import";
import { importPartnerLeadsAction } from "./actions";

type State = { error?: string; created?: number; skipped?: number; deduped?: number };

/** Mass-import partnership leads from a CSV. Upload → auto-map → commit, one step. */
export function PartnerLeadsImport() {
  return (
    <CsvOneStepImport<State>
      action={importPartnerLeadsAction}
      exampleHref="/partnership-leads-example.csv"
      exampleNote="to see exactly which columns are read."
      guide={[
        {
          label: "What each row needs",
          text: "A name and an email or mobile. Job title, company, HQ and direct phones, LinkedIn URL and notes are read when present.",
        },
        {
          label: "Someone already in your CRM",
          text: "An existing contact (same email or mobile) is reused, and a contact that is already a partnership lead is skipped (no duplicates).",
        },
      ]}
      done={(state) => (
        <CsvImportDone
          counts={[
            { label: "New partnership leads", value: state.created },
            { label: "Already partnership leads", value: state.deduped ?? 0 },
            { label: "Skipped, missing details", value: state.skipped ?? 0, tone: "warning" },
          ]}
          links={[{ href: "/partner-leads", label: "View partnership leads" }]}
        />
      )}
    />
  );
}
