import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Video } from "lucide-react";
import { originFor } from "@codefox/shared/apps/registry.ts";
import { hrefWith, textParam } from "@codefox/shared/list/params";
import { HeadBand } from "@brand/react/Frame";
import { EmptyState, PageHeader } from "@brand/react/feedback";
import { db } from "@/db/client";
import { arcticMeetingLink } from "@/lib/arctic-display";
import { pageParam } from "@/lib/pager";
import { requireUser } from "@/lib/session";
import { Card, Pager, formatDate } from "@/components/ui";
import { FilterForm } from "@/components/filter-form";
import { SubmitButton } from "@brand/react/ActionForm";
import { buttonClass } from "@brand/react/controls";
import { recentMeetings } from "@/modules/reporting/service";
import { createLeadFromMeetingAction } from "./actions";
import { AppRecord } from "@brand/react/OtherApp";

export const dynamic = "force-dynamic";
export const metadata = { title: "From meetings" };

const PAGE_SIZE = 25;
const DAYS = 90;

/**
 * The meetings with somebody from outside whom Fennec does not know. One leaves the list once its people
 * are in Fennec.
 */
export default async function LeadMeetingsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireUser();
  const [t, tc, params] = await Promise.all([getTranslations("leads"), getTranslations("common"), searchParams]);
  const query = textParam(params.q);
  const page = pageParam(params.page);
  const now = new Date();
  const { rows, total } = await recentMeetings(db, {
    from: new Date(now.getTime() - DAYS * 86_400_000),
    to: now,
    linked: false,
    external: true,
    query,
    limit: PAGE_SIZE,
    offset: (page - 1) * PAGE_SIZE,
  });
  // The last meeting on a page became a lead: go back to a page that has some.
  if (rows.length === 0 && page > 1) redirect(hrefWith("/leads/meetings", { q: query }));
  const arctic = originFor("recall", process.env);

  return (
    <div className="mx-auto w-full max-w-[1360px] space-y-5">
      <HeadBand composition="collection">
        <PageHeader
          back={{ href: "/leads", label: t("detail.breadcrumb") }}
          title={t("meetings.title")}
          description={t("meetings.subtitle", { days: DAYS })}
          actions={
            <FilterForm action="/leads/meetings">
              <input type="search" name="q" defaultValue={query} aria-label={t("meetings.search")} placeholder={t("meetings.search")} className="fx-input w-64 max-w-full" />
            </FilterForm>
          }
        />
      </HeadBand>
      {rows.length === 0 ? (
        <EmptyState icon={Video} title={query ? tc("noMatches") : t("meetings.none")} hint={query ? tc("noMatchesHint") : t("meetings.noneHint")} />
      ) : (
        <Card className="overflow-hidden">
          <ul className="divide-y divide-border">
            {rows.map((m) => {
              const link = arcticMeetingLink({ url: m.arcticUrl, id: m.meetingId }, arctic);
              return (
                <li key={m.meetingId} className="flex flex-wrap items-start justify-between gap-4 px-5 py-4">
                  <div className="min-w-0 flex-1 basis-80">
                    <AppRecord
                      app="recall"
                      place={false}
                      name={m.title}
                      href={link}
                      detail={[formatDate(new Date(m.startedAt)), t("meetings.minutes", { n: m.durationMinutes }), m.attendees.join(", ")].filter(Boolean).join(" · ")}
                    />
                    {m.summaryTldr ? <p className="mt-1.5 line-clamp-3 text-sm text-muted-foreground">{m.summaryTldr}</p> : null}
                  </div>
                  <form action={createLeadFromMeetingAction}>
                    <input type="hidden" name="meetingId" value={m.meetingId} />
                    <SubmitButton pendingLabel={t("meetings.creating")} className={buttonClass({ variant: "secondary", size: "sm" })}>{t("meetings.create", { count: m.externalCount })}</SubmitButton>
                  </form>
                </li>
              );
            })}
          </ul>
        </Card>
      )}
      <Pager path="/leads/meetings" param="page" page={page} pageSize={PAGE_SIZE} total={total} shown={rows.length} />
    </div>
  );
}
