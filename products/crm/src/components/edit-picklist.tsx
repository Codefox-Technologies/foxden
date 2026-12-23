"use client";

import { useTranslations } from "next-intl";
import type { ActionState } from "@codefox/shared/http/action";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@brand/react/Dialog";
import { buttonClass } from "@brand/react/controls";
import { OptionListEditor, type OffListValue, type OptionRow } from "@/components/option-list-editor";
import { createPicklistOptionAction, setCompanySizeHeadcountAction, updatePicklistOptionAction } from "@/app/(crm)/settings/customize/picklist-actions";

const HEADCOUNT_HINT = "A headcount goes to the band that starts highest at or below it. A band with no start is never picked by a headcount.";

/** "From (employees)": the headcount an enrichment or a LinkedIn capture maps a company by. */
export function CompanySizesEditor({
  title,
  rows,
  offList,
  merge,
  tones = true,
}: {
  title: string;
  tones?: boolean;
  rows: readonly OptionRow[];
  offList?: readonly OffListValue[];
  /** Absent beside the picker. */
  merge?: (from: string, into: string) => Promise<ActionState>;
}) {
  return (
    <OptionListEditor
      mode="options"
      label={title}
      rows={rows}
      offList={offList}
      actions={{
        create: createPicklistOptionAction.bind(null, "company_size"),
        update: updatePicklistOptionAction.bind(null, "company_size"),
        ...(merge ? { merge } : {}),
      }}
      editable
      defaults
      tones={tones}
      values={tones}
      rowText={{ label: (label) => `${label}: from (employees)`, prefix: "From", placeholder: "employees", width: "w-28", save: setCompanySizeHeadcountAction }}
    />
  );
}

export function EditCompanySizes({ title, rows }: { title: string; rows: readonly OptionRow[] }) {
  const t = useTranslations("configKit");
  return (
    <Dialog>
      <DialogTrigger className={buttonClass({ variant: "ghost", size: "xs" })} data-edit-company-sizes="">{t("editList")}</DialogTrigger>
      {/* A native dialog inherits its place's type, right-aligned and medium on a card. */}
      <DialogContent closeLabel={t("close")} className="text-left font-normal">
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>
          {t("editListHint")} {HEADCOUNT_HINT}
        </DialogDescription>
        {/* Never inside a form: the editor's add box is a form of its own. */}
        <div className="mt-4">
          <CompanySizesEditor title={title} rows={rows} tones={false} />
        </div>
      </DialogContent>
    </Dialog>
  );
}
