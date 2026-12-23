import { getTranslations } from "next-intl/server";
import { SearchX, Users } from "lucide-react";
import { LinkButton, Pager } from "@/components/ui";
import { ListFilterBar } from "@/components/list-filter-bar";
import { FilterMenu } from "@brand/react/Filter";
import { SegmentedLinks } from "@brand/react/SegmentedLinks";
import { EmptyState } from "@brand/react/feedback";
import { db } from "@/db/client";
import { pageParam } from "@/lib/pager";
import { portalRungWords } from "@/lib/portal-rung-words";
import { requirePartner } from "@/lib/portal-session";
import {
  LADDER_RUNGS,
  NOT_PROCEEDING,
  ON_HOLD,
  REFERRAL_PHASES,
  type ReferralStage,
} from "@/modules/portal/ladder";
import { listReferrals, pageReferrals, type PortalReferralView } from "@/modules/portal/repository";
import { PageHeading } from "../../_heading";
import { ReferralRows } from "../../_referral-rows";
import { commissionTerms } from "@/modules/portal/window";
import { hrefWith, oneOf, text } from "../_params";

export const metadata = { title: "My referrals" };

const PAGE_SIZE = 25;

/** `stalled` sits inside `open` rather than beside it. */
const VIEWS = ["open", "stalled", "won", "not_proceeding"] as const;
/** The steps a filter can choose; Won and Not proceeding are tabs already. */
const PHASES = REFERRAL_PHASES.filter((p) => p !== "won");
const STAGES: ReferralStage[] = [...LADDER_RUNGS, ON_HOLD, NOT_PROCEEDING];
const SORTS = ["introduced", "days"] as const;

/**
 * The bucket, step and sort are validated against closed lists before they reach the repository, and the
 * partner id comes from the session, never from the URL. A referral that ended shows the date and nothing
 * about why: the loss reason, the objections, the competitor and the win-back plan stay in the CRM.
 */
export default async function PortalReferralsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await requirePartner();
  const [t, tc, params, words] = await Promise.all([
    getTranslations("portal"),
    getTranslations("common"),
    searchParams,
    portalRungWords(db),
  ]);

  const status = oneOf(params.status, VIEWS);
  const phase = oneOf(params.phase, PHASES);
  const stage = oneOf(params.stage, STAGES);
  const owner = text(params.owner);
  const q = text(params.q);
  const sort = oneOf(params.sort, SORTS, "introduced" as const);
  const page = pageParam(params.page);

  const [all, { stalledDays }] = await Promise.all([listReferrals(db, session.partnerId), commissionTerms(db)]);
  const { rows, total, totalUnfiltered, owners } = pageReferrals(all, {
    stalledDays,
    view: status,
    phase,
    stage,
    owner,
    q,
    sort,
    dir: "desc",
    page,
    pageSize: PAGE_SIZE,
  });

  // Counted over every filter EXCEPT the bucket itself, so a tab's count is the list it opens.
  const bucketCount = (bucket?: PortalReferralView) =>
    pageReferrals(all, { view: bucket, phase, stage, owner, q, stalledDays }).total;
  const withCount = (label: string, count: number) => (
    <>
      {label}
      <span className="ms-1.5 tabular-nums text-muted-foreground">{count}</span>
    </>
  );

  const filtered = Boolean(status || phase || stage || owner || q);
  // `totalUnfiltered` is what this partner has ever had: the only honest test for "nothing recorded yet",
  // whatever page is in the URL.
  const neverHadAny = totalUnfiltered === 0;
  const keep = { phase, stage, owner, q, sort: sort === "introduced" ? "" : sort };
  const bucketHref = (next: string) =>
    hrefWith("/portal/referrals", { ...keep, status: next === "all" ? "" : next });
  const sortHref = (next: string) =>
    hrefWith("/portal/referrals", { ...keep, status, sort: next === "introduced" ? "" : next });

  return (
    <div className="space-y-5">
      <PageHeading title={t("referralsTitle")} subtitle={t("referralsSubtitle")} />

      <div className="-mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0">
        <SegmentedLinks
          label={t("referralsTitle")}
          variant="underline"
          value={status ?? "all"}
          href={bucketHref}
          options={[
            { value: "all", label: withCount(t("views.all"), bucketCount()) },
            ...VIEWS.map((v) => ({ value: v, label: withCount(t(`views.${v}`), bucketCount(v)) })),
          ]}
        />
      </div>

      <ListFilterBar
        search={{ label: t("searchReferrals"), value: q }}
        trailing={
          <SegmentedLinks
            label={t("sortLabel")}
            value={sort}
            href={sortHref}
            options={[
              { value: "introduced", label: t("sortNewest") },
              { value: "days", label: t("sortWaiting") },
            ]}
          />
        }
        summary={filtered && totalUnfiltered > 0 ? t("matchedOf", { shown: total, total: totalUnfiltered }) : null}
      >
        {/* Not fields of this form, so without them a filter submit would drop the bucket and the sort. */}
        {status ? <input type="hidden" name="status" value={status} /> : null}
        {sort !== "introduced" ? <input type="hidden" name="sort" value={sort} /> : null}
        {stage ? <input type="hidden" name="stage" value={stage} /> : null}
        <FilterMenu
          submitOnChange
          label={t("filter")}
          clearLabel={tc("clearFilters")}
          defaultValue={{ phase: phase ?? "", owner: owner ?? "" }}
          facets={[
            {
              name: "phase",
              label: t("filterPhase"),
              anyLabel: t("allPhases"),
              options: PHASES.map((p) => ({ value: p, label: t(`phases.${p}`) })),
            },
            {
              name: "owner",
              label: t("filterOwner"),
              anyLabel: t("allOwners"),
              options: owners.map((o) => ({ value: o, label: o, avatar: true })),
            },
          ]}
        />
      </ListFilterBar>

      {rows.length === 0 ? (
        !neverHadAny ? (
          <EmptyState
            icon={SearchX}
            title={t("noneInView")}
            hint={t("noneInViewHint")}
            action={
              <LinkButton href="/portal/referrals" variant="secondary">
                {t("showEverything")}
              </LinkButton>
            }
          />
        ) : (
          <EmptyState icon={Users} title={t("noReferralsYet")} hint={t("noReferralsHint")} />
        )
      ) : (
        <section className="fx-card overflow-hidden" aria-label={t("referralsTitle")}>
          <ReferralRows rows={rows} words={words} t={t} stalledDays={stalledDays} />
        </section>
      )}

      <Pager path="/portal/referrals" param="page" page={page} pageSize={PAGE_SIZE} total={total} shown={rows.length} />
    </div>
  );
}
