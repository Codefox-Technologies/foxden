import { seesTeam } from "@/modules/auth/sees-team";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { db } from "@/db/client";
import { requireUser } from "@/lib/session";
import { pageParam } from "@/lib/pager";
import { enumParam, hrefWith, textParam } from "@codefox/shared/list/params.ts";
import { listUsers } from "@/modules/auth/service";
import { listCampaigns, listProspects } from "@/modules/acquisition/repository";
import type { AcquisitionProspectStatus } from "@/modules/acquisition/validation";
import { Badge, LinkButton, NoValue, Pager, Table, Td, Th, cx, formatDateTime, timeAgo } from "@/components/ui";
import { SortableTh } from "@/components/sortable-th";
import { RecordCards, ViewSwitch, listView } from "@/components/record-cards";
import { EmptyState, PageHeader } from "@brand/react/feedback";
import { Person } from "@brand/react/Avatar";
import { personHue } from "@/common/person-hue";
import { ListFilterBar } from "@/components/list-filter-bar";
import { FilterMenu } from "@brand/react/Filter";
import { SegmentedLinks } from "@brand/react/SegmentedLinks";
import { CompanyMark } from "@/components/company-mark";
import { PagePastEnd } from "@/components/page-past-end";
import { ProspectStatusBadge } from "../status-badge";
import { ScoreMeter } from "../score-meter";
import { HeadBand } from "@brand/react/Frame";

export const dynamic = "force-dynamic";
export const metadata = { title: "Acquisition" };

// One screen, not the whole inbox: the header printed the real total over a
// table the repository caps at 50, with no control to reach row 51.
const PAGE_SIZE = 50;
const STATUSES: AcquisitionProspectStatus[] = ["action_ready", "queued", "needs_review", "accepted", "converted", "rejected", "dismissed"];

// The inbox is a queue and said nothing about its own shape: seven statuses in
// a filter menu, no count anywhere, so "is there anything to work" took a click
// per status. The tabs fold them into the four groups the campaign cards
// already draw, with the same labels, and each one is the filter for its group.
const QUEUE_GROUPS = {
  ready: ["action_ready"],
  review: ["needs_review", "queued"],
  worked: ["accepted", "converted"],
  closed: ["rejected", "dismissed", "archived"],
} as const satisfies Record<string, readonly AcquisitionProspectStatus[]>;
const GROUPS = ["ready", "review", "worked", "closed"] as const;
type QueueGroup = (typeof GROUPS)[number];
// A status in no group is counted by no tab and reachable from none of them.
// `archived` was exactly that: a real value of the enum, set by a real action,
// and invisible here. This fails the build — naming the status it is missing —
// rather than waiting for somebody to notice a prospect that is nowhere.
type UngroupedStatus = Exclude<AcquisitionProspectStatus, (typeof QUEUE_GROUPS)[QueueGroup][number]>;
const _everyStatusIsInAGroup: [UngroupedStatus] extends [never] ? true : UngroupedStatus = true;
void _everyStatusIsInAGroup;

export default async function AcquisitionPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requireUser();
  const t = await getTranslations("acquisition");
  const tc = await getTranslations("common");
  const params = await searchParams;
  const campaignId = typeof params.campaign === "string" ? params.campaign : undefined;
  const statusValue = enumParam(params.status, STATUSES);
  const query = textParam(params.q);
  const ownerParam = textParam(params.owner);
  const view = listView(params.view);
  // The bar's submit DOES carry `group` (a hidden input, so searching inside a
  // tab does not widen the list back out), so the two can arrive together. A
  // single status is the more specific of the pair, so it wins and the tab
  // stands down rather than the page holding two status filters at once.
  const group: QueueGroup | undefined = statusValue
    ? undefined
    : enumParam(params.group, GROUPS);
  // Members only see prospects they own — matches the mutation guard
  // (assertProspectAccess); admins and managers (PLAT-07) see the whole inbox,
  // and only they get the owner picker, since for everyone else it could only
  // ever select themselves.
  const team = seesTeam(user);
  const ownerScope = team ? ownerParam : user.id;
  const page = pageParam(params.page);
  const [result, campaigns, users] = await Promise.all([
    listProspects(db, {
      campaignId,
      status: statusValue ?? (group ? [...QUEUE_GROUPS[group]] : undefined),
      ownerId: ownerScope,
      query,
      sort: textParam(params.sort),
      dir: textParam(params.dir),
      limit: PAGE_SIZE,
      offset: (page - 1) * PAGE_SIZE,
    }),
    listCampaigns(db),
    listUsers(db),
  ]);

  const filtered = Boolean(campaignId || statusValue || group || query || ownerParam);

  // Counts per group, from the breakdown that ignores the status filter itself.
  const byStatus = new Map(result.byStatus.map((row) => [row.status, row.count]));
  const groupCount = (key: QueueGroup) =>
    QUEUE_GROUPS[key].reduce((n, status) => n + (byStatus.get(status) ?? 0), 0);
  const queueTotal = GROUPS.reduce((n, key) => n + groupCount(key), 0);
  // A tab is a filter: pressing it keeps every other choice and returns to the
  // first page, because page 4 of the old filter is nowhere in the new one.
  const groupHref = (key: string) =>
    hrefWith("/acquisition", {
      campaign: campaignId,
      q: query,
      owner: ownerParam,
      view: textParam(params.view),
      group: key || undefined,
    });

  const scoreParts = (match: {
    campaignFitScore: number;
    automationPainScore: number;
    hiringIntensityScore: number;
    recencyScore: number;
    identityQualityScore: number;
  }) => [
    { label: t("score.fit"), value: match.campaignFitScore },
    { label: t("score.pain"), value: match.automationPainScore },
    { label: t("score.intensity"), value: match.hiringIntensityScore },
    { label: t("score.recency"), value: match.recencyScore },
    { label: t("score.identity"), value: match.identityQualityScore },
  ];

  // What the results line says the list is: the group or status, the campaign,
  // and (for an admin, who can pick one) the owner.
  const campaignName = campaignId ? campaigns.find(({ campaign }) => campaign.id === campaignId)?.campaign.name : undefined;
  const ownerName = ownerParam ? users.find((u) => u.id === ownerParam)?.name : undefined;
  const scope = [
    statusValue ? t(`statuses.${statusValue}`) : group ? t(`campaigns.mix.${group}`) : t("allStatuses"),
    campaignName ?? t("allCampaigns"),
    team ? (ownerName ?? t("allOwners")) : null,
  ].filter(Boolean).join(" · ");

  const pager = <Pager path="/acquisition" param="page" page={page} pageSize={PAGE_SIZE} total={result.total} shown={result.rows.length} />;

  // The Leads list's shape (Dorian's pattern): heading and actions, one search
  // bar with the filter and the view switch, tabs with their counts, a results
  // line, then the table, which fits the screen and scrolls under its head.
  return (
    <div className={cx("mx-auto w-full max-w-[1360px]", view !== "cards" && "fit-view")}>
      <HeadBand composition="collection">
        <PageHeader
          title={t("title")}
          description={t("subtitle", { count: queueTotal })}
          actions={
            <div className="flex flex-wrap items-center gap-2">
              <LinkButton href="/acquisition/campaigns" variant="secondary">{t("manageCampaigns")}</LinkButton>
            </div>
          }
        />
      </HeadBand>

      <ListFilterBar
        search={{ label: t("searchPlaceholder"), value: query }}
        trailing={<ViewSwitch path="/acquisition" params={params} view={view} />}
      >
        {/* The group is a tab below, not a select — but it has to survive a
            submit of this bar, or searching from inside a group would silently
            widen the list back to the whole inbox. */}
        {group ? <input type="hidden" name="group" value={group} /> : null}
        <FilterMenu
          facets={[
            {
              name: "campaign",
              label: t("table.campaign"),
              anyLabel: t("allCampaigns"),
              options: campaigns.map(({ campaign }) => ({ value: campaign.id, label: campaign.name })),
            },
            {
              name: "status",
              label: t("table.status"),
              anyLabel: t("allStatuses"),
              options: STATUSES.map((status) => ({ value: status, label: t(`statuses.${status}`) })),
            },
            ...(team
              ? [
                  {
                    name: "owner",
                    label: t("owner"),
                    anyLabel: t("allOwners"),
                    options: users
                      .filter((u) => !u.disabledAt || u.id === ownerParam)
                      .map((u) => ({ value: u.id, label: u.name, avatar: true })),
                  },
                ]
              : []),
          ]}
          defaultValue={{ campaign: campaignId ?? "", status: statusValue ?? "", owner: ownerParam ?? "" }}
          submitOnChange
          label={tc("filter")}
          clearLabel={tc("clearFilters")}
        />
      </ListFilterBar>

      {queueTotal > 0 ? (
        // No tab is pressed while a single status from the Filter menu holds
        // the list: it is narrower than any of them.
        <SegmentedLinks label={t("title")} variant="underline" current="page" value={statusValue ? "status" : (group ?? "")} href={groupHref}
          options={[
            { value: "" as const, title: tc("all"), count: queueTotal },
            ...GROUPS.map((key) => ({ value: key, title: t(`campaigns.mix.${key}`), count: groupCount(key) })),
          ].map((item) => ({ value: item.value, label: <span className="inline-flex items-center gap-2">{item.title}<span className="text-xs font-normal tabular-nums text-muted-foreground">{item.count.toLocaleString("en-GB")}</span></span> }))}
        />
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-2 py-3 text-xs text-muted-foreground">
        <p><strong className="font-medium text-foreground">{t("count", { count: result.total })}</strong>{` · ${scope}`}</p>
        <span>{t("selectHint")}</span>
      </div>

      {result.rows.length === 0 && result.total > 0 ? (
        <PagePastEnd href={hrefWith("/acquisition", { campaign: campaignId, status: statusValue, group, q: query, owner: ownerParam, view: textParam(params.view) })} />
      ) : result.rows.length === 0 ? (
        filtered ? (
          <EmptyState filtered title={tc("noMatches")} hint={tc("noMatchesHint")} action={<LinkButton href="/acquisition">{tc("clearFilters")}</LinkButton>} />
        ) : (
          <EmptyState fox="prowl" title={t("empty")} hint={t("emptyHint")} action={<LinkButton href="/acquisition/campaigns">{t("manageCampaigns")}</LinkButton>} />
        )
      ) : view === "cards" ? (
        <RecordCards
          items={result.rows.map(({ match, prospect, campaignName, ownerName, evidenceCount }) => ({
            id: match.id,
            href: `/acquisition/${match.id}`,
            title: prospect.displayName,
            mark: <CompanyMark name={prospect.displayName} size="md" />,
            subtitle: prospect.primaryLocation,
            amount: (
              <span className="flex flex-col items-end">
                <span>
                  {match.score}
                  <span className="text-muted-foreground">/100</span>
                </span>
                <ScoreMeter parts={scoreParts(match)} total={match.score} />
              </span>
            ),
            badges: (
              <>
                <ProspectStatusBadge status={match.status} label={t(`statuses.${match.status}`)} />
                <Badge tone="outline">{campaignName}</Badge>
              </>
            ),
            facts: [
              { label: t("table.evidence"), value: evidenceCount },
              { label: t("table.owner"), value: ownerName ? <Person name={ownerName} hue={personHue(match.ownerId)} person={match.ownerId} size="xs" /> : tc("unassigned") },
              { label: t("table.updated"), value: timeAgo(match.updatedAt) },
            ],
          }))}
        />
      ) : (
        // Fixed columns, as on Companies: a long name is cut short on one line
        // rather than wrapping its row taller than the rest.
        <Table className="fx-table-stack table-fixed" footer={pager}>
          <thead>
            <tr>
              <Th className="w-[30%]">{t("table.company")}</Th>
              <Th className="fx-col-optional w-[16%]">{t("table.campaign")}</Th>
              <SortableTh sortKey="status" defaultSort="score" className="w-[13%]">{t("table.status")}</SortableTh>
              <SortableTh sortKey="score" defaultSort="score" className="w-[12%]">{t("table.score")}</SortableTh>
              <Th className="fx-col-secondary w-[8%] text-right">{t("table.evidence")}</Th>
              <Th className="fx-col-secondary w-[12%]">{t("table.owner")}</Th>
              <SortableTh sortKey="updated" defaultSort="score" className="fx-col-secondary w-[9%] text-right">{t("table.updated")}</SortableTh>
            </tr>
          </thead>
          <tbody>
            {result.rows.map(({ match, prospect, campaignName, ownerName, evidenceCount }) => (
              <tr key={match.id}>
                <Td className="fx-cell-primary">
                  <span className="flex items-center gap-3">
                    <CompanyMark name={prospect.displayName} size="sm" />
                    <span className="min-w-0">
                      <Link
                        href={`/acquisition/${match.id}`}
                        title={prospect.displayName}
                        className="row-link block truncate font-medium text-foreground hover:text-accent-700"
                      >
                        {prospect.displayName}
                      </Link>
                      <span className="fx-cell-sub">{prospect.primaryLocation}</span>
                    </span>
                  </span>
                </Td>
                <Td className="fx-col-optional truncate">
                  <Link href={`/acquisition?campaign=${match.campaignId}`} className="hover:text-accent-700">{campaignName}</Link>
                </Td>
                <Td className="fx-cell-end"><ProspectStatusBadge status={match.status} label={t(`statuses.${match.status}`)} /></Td>
                {/* The five components that made the score were fetched on every
                    row and shown nowhere; the meter is them, in the width the
                    number already occupies. */}
                <Td data-label={t("table.score")}>
                  <span className="font-semibold tabular-nums">{match.score}</span><span className="text-muted-foreground">/100</span>
                  <ScoreMeter parts={scoreParts(match)} total={match.score} />
                </Td>
                <Td className="fx-num fx-col-secondary">{evidenceCount}</Td>
                <Td className="fx-col-secondary">{ownerName ? <Person name={ownerName} hue={personHue(match.ownerId)} person={match.ownerId} size="xs" /> : <NoValue />}</Td>
                <Td className="fx-num text-xs text-muted-foreground fx-col-secondary">
                  <span title={formatDateTime(match.updatedAt)}>{timeAgo(match.updatedAt)}</span>
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}

      {view === "cards" || (result.rows.length === 0 && result.total > 0) ? <div className="mt-4">{pager}</div> : null}
    </div>
  );
}
