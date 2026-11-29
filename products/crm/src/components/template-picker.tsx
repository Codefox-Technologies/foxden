"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { cx } from "@/components/ui";
import { listTemplatesAction, type TemplateOption } from "@/app/(crm)/settings/templates/actions";
import { Select } from "@brand/react/controls";

/**
 * Reusable "insert template" dropdown. Self-fetches active templates via a
 * server action (so host pages need not pass them down), and hands the
 * chosen one to `onSelect`. Renders nothing when there are no templates — but a
 * load that FAILED stays on screen and says so, because the two are not the
 * same thing and folding them together made a broken fetch look like a CRM with
 * no templates configured.
 *
 * Drop it into any compose surface: `<TemplatePicker onSelect={apply} />`.
 */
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

  // Only ever a genuinely empty list now — a failure keeps `templates` null, so
  // the control stays put, disabled, saying why.
  if (templates && templates.length === 0) return null;

  return (
    <Select
      defaultValue=""
      disabled={!templates}
      aria-label={t("insertTemplate")}
      onChange={(e) => {
        const chosen = templates?.find((t) => t.id === e.target.value);
        if (chosen) onSelect(chosen);
        e.target.value = ""; // let the same template be picked again
      }}
      className={cx(
        // The suite's select at the small register: its chevron, focus ring
        // and disabled state, rather than a hand-rolled copy of each.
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
