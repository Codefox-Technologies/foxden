import { getTranslations } from "next-intl/server";
import { FileClock } from "lucide-react";
import { db } from "@/db/client";
import { requireAdmin } from "@/lib/session";
import { pageParam } from "@/lib/pager";
import { activityFacets } from "@/modules/activities/service";
import { listUsers } from "@/modules/auth/service";
import { LinkButton, Pager } from "@/components/ui";
import { EmptyState } from "@brand/react/feedback";
import { SettingsPageHeader, SettingsSection } from "../components";
import { ActivityFilters } from "../activity-filters";
import { ActivityRows } from "../activity-rows";
import { activityPage, hasActivityFilters, parseActivityFilters } from "../activity-query";

export const dynamic = "force-dynamic";

// One screen, not the last 200 writes. `audit_events` is the highest-churn
// table in the app, and the page took a bare .limit(200) with nothing under it
// — so an admin investigating anything older than a busy afternoon simply could
// not reach it. Same shape the five record lists already use.
const PAGE_SIZE = 100;

export default async function AuditPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const page = pageParam(params.page);
  const filters = parseActivityFilters(params);
  const filtered = hasActivityFilters(filters);
  const [, t, tc, tp, { rows, total }, facets, teamUsers] = await Promise.all([
    requireAdmin(),
    getTranslations("settings.audit"),
    getTranslations("common"),
    getTranslations("settings.pages"),
    activityPage(db, { filters, page, pageSize: PAGE_SIZE }),
    activityFacets(db),
    listUsers(db),
  ]);

  return (
    <div>
      <SettingsPageHeader
        icon={FileClock}
        title={tp("auditTitle")}
        description={tp("auditDescription")}
      />

      <SettingsSection title={t("listTitle")} description={t("intro")} flush>
        <div className="px-5 pt-4">
          <ActivityFilters
            path="/settings/audit"
            actions={facets.actions}
            entityTypes={facets.entityTypes}
            users={teamUsers.map((u) => ({ id: u.id, name: u.name }))}
            values={filters}
            summary={filtered ? t("matched", { total }) : null}
          />
        </div>

        {/* Three different nothings, and the page used to draw the first branch
            for all of them: the guard was `total === 0`, so `?page=999` on an
            instance with 50 events took the table branch and rendered a header
            row over an empty body. `rows.length` is what decides whether there
            is a table; the total only decides the words. */}
        {rows.length === 0 ? (
          <div className="px-5 pb-5">
            {filtered ? (
              <EmptyState
                filtered
                title={tc("noMatches")}
                hint={tc("noMatchesHint")}
                action={
                  <LinkButton href="/settings/audit" size="sm">
                    {tc("clearFilters")}
                  </LinkButton>
                }
              />
            ) : total === 0 ? (
              <EmptyState fox="curl" title={t("empty")} hint={t("emptyHint")} />
            ) : (
              <EmptyState
                filtered
                title={t("pastEnd")}
                hint={t("pastEndHint", { total })}
                action={
                  <LinkButton href="/settings/audit" size="sm">
                    {t("backToFirst")}
                  </LinkButton>
                }
              />
            )}
          </div>
        ) : (
          <ActivityRows rows={rows} />
        )}

        <div className="border-t border-border/60 px-5 py-3 empty:hidden">
          <Pager
            path="/settings/audit"
            param="page"
            page={page}
            pageSize={PAGE_SIZE}
            total={total}
            shown={rows.length}
          />
        </div>
      </SettingsSection>
    </div>
  );
}
