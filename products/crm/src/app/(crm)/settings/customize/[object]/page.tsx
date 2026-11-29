import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Building2, History, Inbox, Kanban, Users } from "lucide-react";
import { db } from "@/db/client";
import { requireUser } from "@/lib/session";
import type { ObjectKey } from "@/modules/data-model/catalog";
import { listFields } from "@/modules/data-model/service";
import { listCustomFields } from "@/modules/custom-fields/service";
import type { CustomEntity } from "@/modules/custom-fields/values";
import { LinkButton } from "@/components/ui";
import { SegmentedLinks } from "@brand/react/SegmentedLinks";
import { SettingsPageHeader, SettingsStack } from "../../components";
import { FieldsView } from "./fields-view";
import { CustomFieldsView } from "./custom-fields-view";
import { getSettings } from "@/modules/settings/registry";
import { stageLabel } from "@/modules/leads/stage-labels";
import { LEAD_LADDER } from "@/modules/data-model/required-fields";
import { listPipelinesWithStages } from "@/modules/pipelines/service";
import type { RuleStage } from "./required-control";

export const dynamic = "force-dynamic";

type View = "fields";

/**
 * Settings → Customize: one page per record type, under the address the nav
 * links to: its Fields. The record page's layout was a view here earlier;
 * it is edited on the record page itself now (Edit layout, for the person or
 * the team), so this page points there (Corwin: Settings holds the model).
 *
 * Readable by every member, as Settings → Pipelines is: what a record holds is
 * everybody's business and changing it is an admin's. History is an admin's
 * too, because it opens Settings → Audit, which is.
 */
const PAGES: Record<string, { object: ObjectKey & CustomEntity; tab: string; icon: typeof Inbox; views: readonly View[] }> = {
  leads: { object: "lead", tab: "customizeLeads", icon: Inbox, views: ["fields"] },
  contacts: { object: "contact", tab: "customizeContacts", icon: Users, views: ["fields"] },
  companies: { object: "company", tab: "customizeCompanies", icon: Building2, views: ["fields"] },
  deals: { object: "deal", tab: "customizeDeals", icon: Kanban, views: ["fields"] },
};

// The configuration written so far is all settings rows: lead sources, company
// sizes, stage names and hidden columns live in app_settings until they become
// rows of their own.
const HISTORY = "/settings/audit?entityType=app_settings";

export default async function CustomizePage({
  params,
  searchParams,
}: {
  params: Promise<{ object: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ object: segment }, query] = await Promise.all([params, searchParams]);
  const page = Object.hasOwn(PAGES, segment) ? PAGES[segment] : undefined;
  if (!page) notFound();
  const view = page.views.find((v) => v === query.view) ?? "fields";
  const [user, [model], custom, settings, pipelines, t, tt, tp] = await Promise.all([
    requireUser(),
    listFields(db, { object: page.object }),
    listCustomFields(db, page.object),
    getSettings(db),
    page.object === "deal" ? listPipelinesWithStages(db) : Promise.resolve([]),
    getTranslations("settings.customize"),
    getTranslations("settings.tabs"),
    getTranslations("settings.pages"),
  ]);

  // Where a required field's rule can start (Corwin): a lead's stages
  // after New, an opportunity's open and won stages, by pipeline when there are several.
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
        icon={page.icon}
        title={tt(page.tab)}
        description={tp(`${page.tab}Description`)}
        actions={
          user.role === "admin" ? (
            <LinkButton href={HISTORY} size="sm">
              <History className="size-3.5" aria-hidden="true" />
              {t("history")}
            </LinkButton>
          ) : undefined
        }
      />
      <SettingsStack>
        {/* One choice is not a choice: the switch appears with a type's second view. */}
        {page.views.length > 1 ? (
          <SegmentedLinks
            label={t("view")}
            value={view}
            href={(v) => `/settings/customize/${segment}?view=${v}`}
            options={page.views.map((v) => ({ value: v, label: t(`views.${v}`) }))}
          />
        ) : null}
        {/* The record page's layout is edited on the page (Corwin). */}
        <p className="text-sm text-muted-foreground" data-layout-pointer="">
          {t("layoutPointer")}{" "}
          <Link href={`/${segment}`} className="font-medium text-accent-700 hover:underline">{t("layoutPointerLink")}</Link>
        </p>
            <FieldsView object={page.object} fields={(model?.fields ?? []).filter((f) => f.builtin)} admin={user.role === "admin"} stages={stages} t={t} />
            {/* An admin's own fields (Corwin): added, renamed, moved and archived here. */}
            <CustomFieldsView
              entity={page.object}
              noun={(model?.label ?? "").toLowerCase()}
              fields={custom}
              admin={user.role === "admin"}
              stages={stages}
              rules={rules}
              t={t}
            />
      </SettingsStack>
    </div>
  );
}
