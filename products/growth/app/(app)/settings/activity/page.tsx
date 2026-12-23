import type { Metadata } from "next";
import { buttonClass } from "@/packages/brand/react/controls";
import { SegmentedLinks } from "@/packages/brand/react/SegmentedLinks";
import { ActivityLog } from "@/packages/brand/react/ActivityLog";
import { SettingsSection } from "@/packages/brand/react/Layouts";
import { TimesIn } from "@/components/shell/TimesIn";
import { SettingsFrame } from "@/components/settings/SettingsFrame";
import { textParam, hrefWith } from "@codefox/shared/list/params.ts";
import { Pagination } from "@/packages/brand/react/Navigation";
import { activityPage } from "@/lib/audit/read";
import { activityActor, privacyWhere } from "@/lib/compliance/record";
import { LIST_PAGE } from "@/lib/list-page";
import { activityWhat } from "@/lib/audit/words";
import { requireManagerPageUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { settingsPage } from "@/lib/settings/pages";
import { HEAD } from "@/lib/brand/head";

export const metadata: Metadata = { title: "Activity log" };
export const dynamic = "force-dynamic";

/**
 * Growth's own data, so it stays here connected or not; Foxden Admin reads the same rows
 * (`activity.read`).
 */
export default async function ActivityPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requireManagerPageUser();
  const page = settingsPage("activity");
  const query = await searchParams;
  const privacy = textParam(query.show) === "privacy";
  const at = Math.max(0, Number(textParam(query.at) ?? 0) || 0);
  const { entries, next, prev } = await activityPage(getDb(), { after: textParam(query.after), before: textParam(query.before), ...(privacy ? { where: privacyWhere() } : {}), limit: LIST_PAGE });
  const base = "/settings/activity";
  const own = privacy ? { show: "privacy" } : {};
  return (
    <SettingsFrame user={user} current="activity">
      <SettingsSection
        titleHidden
        title={page.label}
        description={page.blurb}
        actions={
          privacy ? (
            <a className={buttonClass({ variant: "secondary", size: "sm" })} href="/settings/activity/export" download>
              Export
            </a>
          ) : undefined
        }
      >
        <ActivityLog
          embedded
          stack="line"
          caption={page.label}
          switchKey="swift.activity.view"
          zone={false}
          filters={
            <SegmentedLinks
              label="Show"
              size="sm"
              value={privacy ? "privacy" : "all"}
              href={(v) => (v === "privacy" ? `${base}?show=privacy` : base)}
              options={[
                { value: "all", label: "Everything" },
                { value: "privacy", label: "Privacy" },
              ]}
            />
          }
          entries={entries.map((e) => ({ id: e.id, at: e.at, who: activityActor(e), what: activityWhat(e) }))}
          empty={{ title: "Nothing has changed yet", hint: `What people, agents and ${HEAD.name} itself change is recorded here: contacts, imports, emails, settings and who can use ${HEAD.name}.` }}
          pagination={
            next || prev ? (
              <Pagination
                from={entries.length ? at + 1 : 0}
                to={at + entries.length}
                prevHref={prev ? hrefWith(base, { ...own, before: prev, at: Math.max(0, at - LIST_PAGE) || undefined }) : null}
                nextHref={next ? hrefWith(base, { ...own, after: next, at: at + entries.length }) : null}
              />
            ) : undefined
          }
        />
        <TimesIn />
      </SettingsSection>
    </SettingsFrame>
  );
}
