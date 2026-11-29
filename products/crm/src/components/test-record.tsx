"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { FlaskConical } from "lucide-react";
import { SubmitButton } from "@brand/react/ActionForm";
import { buttonClass } from "@brand/react/controls";
import { setTestRecordAction } from "@/app/(crm)/test-record-actions";
import { ActionForm } from "@/components/action-form";
import { Badge } from "@/components/ui";
import type { TestRecordKind } from "@/modules/test-records/service";

/**
 * What a test record wears wherever it is still listed (Bastian's PRD, section 5
 * rule 7): lists show test records so they can be found and unflagged, and
 * every number leaves them out. A person carries no flag of their own, so
 * their badge (`person`) says where theirs comes from instead.
 */
export function TestBadge({ person = false, className }: { person?: boolean; className?: string }) {
  const t = useTranslations("testRecords");
  return (
    <Badge tone="warning" title={t(person ? "personHint" : "hint")} className={className}>
      {t("badge")}
    </Badge>
  );
}

/**
 * The admin's switch on a company, lead or opportunity page. It sets the
 * record's own flag. A lead or an opportunity that is a test only because its
 * company is flagged gets a link to that company instead: an own flag set there
 * would outlive clearing the company, and the company is where it is cleared.
 * The page renders it for admins alone, and the action refuses anyone else.
 */
export function TestRecordToggle({
  kind,
  id,
  isTest,
  flaggedCompany = null,
}: {
  kind: TestRecordKind;
  id: string;
  isTest: boolean;
  /** The flagged company that makes this record a test while its own flag is clear. */
  flaggedCompany?: { id: string; name: string } | null;
}) {
  const t = useTranslations("testRecords");
  const tc = useTranslations("common");
  if (!isTest && flaggedCompany) {
    return (
      <Link href={`/companies/${flaggedCompany.id}`} className="text-xs text-muted-foreground hover:text-accent-700">
        {t("inherited", { company: flaggedCompany.name })}
      </Link>
    );
  }
  return (
    <ActionForm
      action={setTestRecordAction.bind(null, kind, id, !isTest)}
      messageAt="end"
      className="flex flex-col items-end gap-1"
    >
      <SubmitButton pendingLabel={tc("saving")} className={buttonClass({ size: "sm" })}>
        <FlaskConical className="size-3.5" aria-hidden />
        {isTest ? t("unmark") : t("mark")}
      </SubmitButton>
    </ActionForm>
  );
}
