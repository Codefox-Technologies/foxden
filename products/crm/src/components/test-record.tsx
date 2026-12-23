"use client";

import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui";

export function TestBadge({ person = false, className }: { person?: boolean; className?: string }) {
  const t = useTranslations("testRecords");
  return (
    <Badge tone="warning" title={t(person ? "personHint" : "hint")} className={className}>
      {t("badge")}
    </Badge>
  );
}
