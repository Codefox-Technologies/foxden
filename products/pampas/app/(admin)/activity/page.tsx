import type { Metadata } from "next";
import Form from "next/form";
import { Activity } from "lucide-react";
import NextLink from "next/link";
import { Card, buttonClass } from "@/packages/brand/react/controls";
import { CardBody } from "@/packages/brand/react/Card";
import { EmptyState, PageHeader } from "@/packages/brand/react/feedback";
import { FilterMenu } from "@/packages/brand/react/Filter";
import { HeadBand, ScopeLine } from "@/packages/brand/react/Frame";
import { Icon } from "@/packages/brand/react/icons";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { ToolbarBand } from "@/packages/brand/react/ToolbarBand";
import { requirePageUser } from "@/lib/auth/require-page-user";
import { enumParam } from "@codefox/shared/list/params.ts";
import { ACTIVITY_LIMIT, listActivity, type ActivityFilter } from "@/lib/audit/feed";
import { activityActor, activityVerb } from "./activity-words";
import { ActivityTimeline } from "./ActivityTimeline";
import { Glance, GlanceList, GlanceRow, PAGE_WIDTH, PageBody } from "../forms/[id]/page-frame";

export const metadata: Metadata = { title: "Activity" };

export const dynamic = "force-dynamic";

const FILTERS: Array<{ value: ActivityFilter; label: string }> = [
  { value: "all", label: "All" },
  { value: "forms", label: "Forms" },
  { value: "responses", label: "Responses" },
  { value: "recipients", label: "Recipients" },
  { value: "deliveries", label: "Deliveries" },
  { value: "api", label: "API" },
  { value: "system", label: "System" },
];

const capital = (words: string) => words.charAt(0).toUpperCase() + words.slice(1);

export default async function ActivityPage({ searchParams }: { searchParams: Promise<{ filter?: string }> }) {
  await requirePageUser("/activity");
  const sp = await searchParams;
  const filter = enumParam(sp.filter, FILTERS.map((f) => f.value), "all");
  const rows = await listActivity(filter);
  const kind = FILTERS.find((f) => f.value === filter)!;

  const sentence = rows.length === 0
    ? "Nothing recorded yet."
    : `${rows.length === ACTIVITY_LIMIT ? `The latest ${ACTIVITY_LIMIT}` : rows.length} ${rows.length === 1 ? "event" : "events"}${filter === "all" ? "" : ` about ${kind.label === "API" ? "the API" : kind.label.toLowerCase()}`}, newest first.`;

  const people = new Set(rows.map((row) => activityActor(row.actorLabel, row.actorName)).filter((actor) => actor.person).map((actor) => actor.name));
  const forms = new Set(rows.filter((row) => row.targetHref?.startsWith("/forms/")).map((row) => row.targetHref!.split("/")[2]));
  const verbs = [...rows.reduce((counts, row) => counts.set(activityVerb(row.action, row.meta), (counts.get(activityVerb(row.action, row.meta)) ?? 0) + 1), new Map<string, number>())]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5);

  return (
    <>
      <HeadBand maxWidth={PAGE_WIDTH}>
        <PageHeader title="Activity" description={sentence} />
        <ScopeLine icon={<Icon name="activity" />} scope="What operators, respondents and the system did">
          , across every form · read at <LocalTime at={new Date()} format="time" />
        </ScopeLine>
      </HeadBand>

      <PageBody
        asideTitle="Activity at a glance"
        aside={<>
          <Glance
            fox
            title="This feed"
            figure={`${rows.length} ${rows.length === 1 ? "event" : "events"}`}
            subtitle={filter === "all" ? "Everything recorded, newest first." : `Only ${kind.label === "API" ? "the API" : kind.label.toLowerCase()}.`}
          >
            {rows.length ? (
              <GlanceList label="This feed">
                <GlanceRow label="Newest"><LocalTime at={rows[0]!.at} format="relative" /></GlanceRow>
                <GlanceRow label="Oldest shown"><LocalTime at={rows[rows.length - 1]!.at} format="relative" /></GlanceRow>
                {people.size > 0 ? <GlanceRow label="People">{people.size}</GlanceRow> : null}
                <GlanceRow label="Forms touched">{forms.size}</GlanceRow>
              </GlanceList>
            ) : null}
          </Glance>
          {verbs.length ? (
            <Glance title="What happened most">
              <GlanceList label="What happened most">
                {verbs.map(([verb, count]) => <GlanceRow key={verb} label={capital(verb)}>{count}</GlanceRow>)}
              </GlanceList>
            </Glance>
          ) : null}
          <Glance title="What is recorded">
            <p className="pmps-glance-note">
              Every change to a form, every response submitted, every invite, every delivery sent or given up on,
              and every change made through the API or an agent. Each entry names who did it, an API key by its
              label and who created it; Details carries what the record kept.
            </p>
          </Glance>
        </>}
      >
        <div className="grid gap-4">
          <ToolbarBand label="Filter activity">
            {/* A GET form (next/form, so it navigates client-side as the old links
                did): the menu's hidden input carries `filter`, and clearing it
                submits `filter=`, which enumParam reads as "all". */}
            <Form action="/activity">
              <FilterMenu
                submitOnChange
                facets={[
                  {
                    name: "filter",
                    label: "Activity",
                    anyLabel: "All",
                    options: FILTERS.filter((f) => f.value !== "all"),
                  },
                ]}
                defaultValue={{ filter: filter === "all" ? "" : filter }}
              />
            </Form>
          </ToolbarBand>

          {rows.length === 0 ? (
            filter === "all" ? (
              <EmptyState fox="curl" title="No activity yet" hint="Events appear here as forms are built, published, answered and delivered. Start by making a form."
                action={<NextLink className={buttonClass({ size: "sm", variant: "primary" })} href="/forms">Go to Forms</NextLink>} />
            ) : (
              <EmptyState icon={Activity} title="No matching activity" hint="Nothing of this kind has happened yet. Choose All to see every event."
              action={<NextLink className={buttonClass({ size: "sm" })} href="/activity">Show all activity</NextLink>} />
            )
          ) : (
            <Card>
              <CardBody>
                <ActivityTimeline rows={rows} />
              </CardBody>
            </Card>
          )}
        </div>
      </PageBody>
    </>
  );
}
