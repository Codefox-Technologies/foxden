import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Database, History } from "lucide-react";
import { db } from "@/db/client";
import { requireUser } from "@/lib/session";
import type { ObjectKey } from "@/modules/data-model/catalog";
import { listFields } from "@/modules/data-model/service";
import { listCustomFields } from "@/modules/custom-fields/service";
import type { CustomEntity } from "@/modules/custom-fields/values";
import { LinkButton } from "@/components/ui";
import { SegmentedLinks } from "@brand/react/SegmentedLinks";
import { SettingsPageHeader, SettingsStack } from "../components";
import { ColumnsSection } from "./columns-section";
import { PicklistSection } from "./picklist-section";
import { FieldsView } from "./fields-view";
import { CustomFieldsView } from "./custom-fields-view";
import { getSettings } from "@/modules/settings/registry";
import { stageLabel } from "@/modules/leads/stage-labels";
import { LEAD_LADDER } from "@/modules/data-model/required-fields";
import { listPipelinesWithStages } from "@/modules/pipelines/service";
import type { RuleStage } from "./required-control";

export const dynamic = "force-dynamic";

/**
 * Readable by every member; changing it, its dropdowns and the team's columns is a manager's. The record
 * page's layout is edited on the record page itself.
 */
const PAGES = {
  leads: { object: "lead", tab: "customizeLeads" },
  deals: { object: "deal", tab: "customizeDeals" },
  companies: { object: "company", tab: "customizeCompanies" },
  contacts: { object: "contact", tab: "customizeContacts" },
} as const satisfies Record<string, { object: ObjectKey & CustomEntity; tab: string }>;
type Segment = keyof typeof PAGES;
const COLUMNS = "columns";

const HISTORY = "/settings/audit?entityType=app_settings";

export default async function CustomizePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const asked = String((await searchParams).object ?? "");
  const segment: Segment = Object.hasOwn(PAGES, asked) ? (asked as Segment) : "leads";
  const page = PAGES[segment];
  const admin = (await requireUser()).role === "admin";
  const columns = admin && asked === COLUMNS;
  const [[model], custom, settings, pipelines, t, tt, tp] = await Promise.all([
    listFields(db, { object: page.object }),
    listCustomFields(db, page.object),
    getSettings(db),
    page.object === "deal" ? listPipelinesWithStages(db) : Promise.resolve([]),
    getTranslations("settings.customize"),
    getTranslations("settings.tabs"),
    getTranslations("settings.pages"),
  ]);

  // Where a required field's rule can start: a lead's stages after New, an opportunity's open and won
  // stages.
  const stages: RuleStage[] =
    page.object === "lead"
      ? LEAD_LADDER.slice(1).map((slug) => ({ value: slug, label: stageLabel(settings.leadStageLabels, slug) }))
      : pipelines.flatMap((p) =>
          p.stages.filter((s) => !s.isLost).map((s) => ({ value: s.id, label: pipelines.length > 1 ? `${p.name}: ${s.name}` : s.name })),
        );
  const rules = new Map((model?.fields ?? []).filter((f) => !f.builtin).map((f) => [f.key, f.required]));

  return (
    <div>
      <SettingsPageHeader
        icon={Database}
        title={tt("dataModel")}
        description={tp("dataModelDescription")}
        actions={
          admin ? (
            <LinkButton href={HISTORY} size="sm">
              <History className="size-3.5" aria-hidden="true" />
              {t("history")}
            </LinkButton>
          ) : undefined
        }
      />
      <SettingsStack>
        <SegmentedLinks
          label={tt("dataModel")}
          value={columns ? COLUMNS : segment}
          href={(v) => `/settings/customize?object=${v}`}
          options={[
            ...(Object.keys(PAGES) as Segment[]).map((v) => ({ value: v as string, label: tt(PAGES[v].tab) })),
            ...(admin ? [{ value: COLUMNS, label: tt("customizeColumns") }] : []),
          ]}
          className="max-w-full overflow-x-auto"
        />
        {columns ? (
          <ColumnsSection />
        ) : (
          <>
            <p className="text-sm text-muted-foreground" data-layout-pointer="">
              {t("layoutPointer")}{" "}
              <Link href={`/${segment}`} className="font-medium text-accent-700 hover:underline">{t("layoutPointerLink")}</Link>
            </p>
            <FieldsView object={page.object} fields={(model?.fields ?? []).filter((f) => f.builtin)} admin={admin} stages={stages} t={t} />
            <CustomFieldsView
              entity={page.object}
              noun={(model?.label ?? "").toLowerCase()}
              fields={custom}
              admin={admin}
              stages={stages}
              rules={rules}
              t={t}
            />
            {admin && segment === "leads" ? <PicklistSection list="lead_source" /> : null}
            {admin && segment === "companies" ? <PicklistSection list="company_size" /> : null}
          </>
        )}
      </SettingsStack>
    </div>
  );
}
