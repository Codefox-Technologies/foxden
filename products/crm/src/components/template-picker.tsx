"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { cx } from "@/components/ui";
import { listTemplatesAction, type TemplateOption } from "@/app/(crm)/settings/templates/actions";
import { Select } from "@brand/react/controls";

/** Renders nothing when there are no templates, but a load that FAILED stays on screen and says so. */
export function TemplatePicker({
  onSelect,
  className,
}: {
  onSelect: (template: TemplateOption) => void;
  className?: string;
}) {
  const t = useTranslations("composer");
  const [templates, setTemplates] = useState<TemplateOption[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    listTemplatesAction()
      .then(setTemplates)
      .catch(() => setFailed(true));
  }, []);

  // Only a genuinely empty list: a failure keeps `templates` null, so the control stays put, disabled,
  // saying why.
  if (templates && templates.length === 0) return null;

  return (
    <Select
      defaultValue=""
      disabled={!templates}
      aria-label={t("insertTemplate")}
      onChange={(e) => {
        const chosen = templates?.find((t) => t.id === e.target.value);
        if (chosen) onSelect(chosen);
        e.target.value = "";
      }}
      className={cx(
        "fx-select fx-input-sm w-auto min-w-0 text-muted-foreground",
        className,
      )}
    >
      <option value="" disabled>
        {templates
          ? t("insertTemplatePlaceholder")
          : failed
            ? t("templatesUnavailable")
            : t("templatesLoading")}
      </option>
      {templates?.map((t) => (
        <option key={t.id} value={t.id}>
          {t.name}
        </option>
      ))}
    </Select>
  );
}
