import Link from "next/link";
import { ArrowUpRight, PhoneCall, Plus, Target, Users } from "lucide-react";
import { Person } from "@brand/react/Avatar";
import { personHue } from "@/common/person-hue";
import { Popup } from "@/components/popup";
import { db } from "@/db/client";
import { businessDateString } from "@/common/business-days";
import { requireAdmin } from "@/lib/session";
import { pageParam } from "@/lib/pager";
import { formatCentimes } from "@/common/money";
import { listUsers } from "@/modules/auth/service";
import { listCallTargets, listTargets } from "@/modules/targets/service";
import { getSettings } from "@/modules/settings/registry";
import { renameRecords } from "@/modules/leads/noun";
import { FluidStageBars } from "@brand/react/FluidCharts";
import { ListFilterBar } from "@/components/list-filter-bar";
import { FilterMenu, Segmented } from "@brand/react/Filter";
import { Badge, LinkButton, Pager, Table, Td, Th, formatDate } from "@/components/ui";
import { EmptyState } from "@brand/react/feedback";
import { SettingsPageHeader, SettingsSection, SettingsStack } from "../components";
import { CallTargetForm, TargetForm } from "./target-form";
import { SETTINGS_HEADS } from "../heads";

export const dynamic = "force-dynamic";
export const metadata = { title: "Sales targets" };

const PERIODS = ["month", "quarter", "year"] as const;

// Period/currency groups per screen, not targets: one row per rep per period is
// a dozen groups a year, which is slow growth and still unbounded, this page
// was the one list in settings with no way past its own end.
const PAGE_SIZE = 12;

function isPeriod(v: unknown): v is (typeof PERIODS)[number] {
  return typeof v === "string" && (PERIODS as readonly string[]).includes(v);
}

/**
 * Where a sales target is set.
 *
 * Until now there was nowhere. `setTarget` shipped with the brief and its only
 * caller was the `set_target` MCP tool, so the dashboard's own empty state read
 * "No team target set for this period. Set one via the `set_target` MCP tool",
 * a CRM telling a sales manager to call a developer tool. Production has zero
 * targets, which is not a choice anyone made: the Team attainment tile has
 * shown a dash since it shipped because there was no way to fill it in.
 *
 * A target is measured only against deals billed in its own currency, which is
 * the rule Bastian confirmed on 3 September ("one target, one currency"). The
 * form therefore offers exactly the currencies a deal can be billed in, a
 * target in anything else could never be attained, because no deal could ever
 * count towards it.
 *
 * The list is grouped by period AND currency for that same reason: a bar chart
 * of a team target beside the reps' is the one sanity check this screen exists
 * to enable, and it is only a check while every bar in it is the same money.
 */
export default async function TargetsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const period = isPeriod(params.period) ? params.period : undefined;
  const whose = typeof params.whose === "string" && params.whose ? params.whose : undefined;
  const filtered = Boolean(period || whose);
  const page = pageParam(params.page);

  const [, users, targets, allTargets, settings, callTargets] = await Promise.all([
    requireAdmin(),
    listUsers(db),
    // The service already took these; the page simply never passed them.
    listTargets(db, {
      period,
      scope: whose === "team" ? "team" : undefined,
      ownerId: whose && whose !== "team" ? whose : undefined,
    }),
    // The denominator for the filtered count. The section heading printed the
    // matched number alone, so "3 targets" after picking a rep read as the
    // workspace total.
    filtered ? listTargets(db) : null,
    getSettings(db),
    listCallTargets(db),
  ]);
  const totalTargets = allTargets?.length ?? targets.length;
  const reps = users.filter((u) => u.disabledAt === null && u.kind === "person");
  const nameOf = new Map(users.map((u) => [u.id, u.name ?? u.email]));
  // One row per scope, the team's first (listCallTargets orders it so).
  const callRows = new Map<string | null, { day?: number; week?: number }>();
  for (const t of callTargets) callRows.set(t.ownerId, { ...callRows.get(t.ownerId), [t.period]: t.calls });
  // Server-rendered so the default period does not depend on the reader's clock,
  // and on the business calendar the period is counted on: the UTC date is
  // still yesterday for the first four hours of a Dubai day, so a target saved
  // with the default on the 1st landed on the month that had just ended.
  const today = businessDateString();
  // Named on the page because it decides where a quarter or a year snaps to.
  const fiscalYearStart = new Intl.DateTimeFormat("en-GB", { month: "long", timeZone: "UTC" }).format(
    new Date(Date.UTC(2000, settings.fiscalYearStartMonth - 1, 1)),
  );

  // `listTargets` orders by period_start ASCENDING, so the oldest target sat at
  // the top of a list with no pager and this year's at the bottom. The whole
  // filtered set is in hand, there is no page to sort within, so reversing it
  // here is exact rather than a sort of one screenful. Period and currency break
  // the ties: a month and a quarter can share a start, and so can two currencies,
  // and a group left in no fixed order can be split or repeated across pages.
  type Group = {
    period: (typeof targets)[number]["period"];
    periodStart: string;
    currency: string;
    rows: typeof targets;
  };
  const groups = new Map<string, Group>();
  for (const target of targets) {
    const key = `${target.period}|${target.periodStart}|${target.currency}`;
    const group: Group = groups.get(key) ?? {
      period: target.period,
      periodStart: target.periodStart,
      currency: target.currency,
      rows: [],
    };
    group.rows.push(target);
    groups.set(key, group);
  }
  const ordered = [...groups.values()].sort(
    (a, b) =>
      b.periodStart.localeCompare(a.periodStart) ||
      a.period.localeCompare(b.period) ||
      a.currency.localeCompare(b.currency),
  );
  // Grouping needs the whole filtered set, so the page is taken after it: the
  // bars inside a group are only comparable while the group is whole.
  const shown = ordered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  // The rules each dialog opens with.
  const callHelp =
    renameRecords("Net-new outbound calls a day and a week. A call to someone on an open opportunity does not count towards them. Saving again replaces a target; 0 clears it.", settings);
  const revenueHelp = renameRecords(`Saving over an existing target for the same scope, period and currency replaces it; another currency is a second target. Any date inside the period will do, it snaps to the first day. Years and quarters follow the financial year, which starts in ${fiscalYearStart} (Settings → Options); months are calendar months. A target is measured only against deals billed in its own currency, so a rep selling in two currencies needs a target in each. Set one to 0 to retire it: the dashboard leaves it out.`, settings);

  return (
    <div>
      <SettingsPageHeader
        icon={Target}
        title={SETTINGS_HEADS.targets.title}
        description={SETTINGS_HEADS.targets.description}
        actions={
          <>
            <Popup size="default" icon={<PhoneCall className="size-4" aria-hidden />} label="Set a calling target" title="Set a calling target" description="Calls a day or a week, for the team or one rep.">
              <CallTargetForm reps={reps} help={callHelp} />
            </Popup>
            <Popup variant="primary" size="default" icon={<Plus className="size-4" aria-hidden />} label="Set a revenue target" title="Set a revenue target" description="Revenue for a month, a quarter or a year, for the team or one rep.">
              <TargetForm
                reps={reps}
                today={today}
                currencies={settings.currencies}
                defaultCurrency={settings.defaultCurrency}
                help={revenueHelp}
              />
            </Popup>
          </>
        }
      />

      <SettingsStack>
        <SettingsSection title="Calling targets" description="Net-new outbound calls a day and a week, for the team and each rep." flush>
          {callRows.size > 0 ? (
            <Table className="fx-table-stack table-fixed">
              <thead>
                <tr>
                  <Th>Whose</Th>
                  <Th className="w-[22%] text-right">A day</Th>
                  <Th className="w-[22%] text-right">A week</Th>
                </tr>
              </thead>
              <tbody>
                {[...callRows].map(([ownerId, row]) => (
                  <tr key={ownerId ?? "team"}>
                    <Td className="fx-cell-primary font-medium text-foreground">
                      {ownerId ? (
                        <Person name={nameOf.get(ownerId) ?? ownerId} hue={personHue(ownerId)} person={ownerId} size="xs" />
                      ) : (
                        <span className="inline-flex items-center gap-2">
                          <span className="inline-flex size-6 items-center justify-center rounded-full bg-[var(--fx-accent-soft)] text-[var(--fx-accent-ink)] v9:bg-[var(--fx-surface-2)] v9:text-[var(--fx-muted)]">
                            <Users className="size-3.5" aria-hidden />
                          </span>
                          Team
                        </span>
                      )}
                    </Td>
                    <Td data-label="A day" className="text-right tabular-nums">{row.day ?? <span className="text-muted-foreground">Not set</span>}</Td>
                    <Td data-label="A week" className="text-right tabular-nums">{row.week ?? <span className="text-muted-foreground">Not set</span>}</Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          ) : (
            <div className="p-5">
              <EmptyState bare headingLevel={3} title="No calling targets yet" hint="Set the team's, or one rep's, with Set a calling target." />
            </div>
          )}
        </SettingsSection>

        <SettingsSection
          title="Revenue targets"
          actions={<Badge tone="outline">{`${totalTargets} target${totalTargets === 1 ? "" : "s"}`}</Badge>}
          description="Newest period first. The dashboard shows the one matching the period you have selected there."
        >
          <ListFilterBar summary={filtered ? `${targets.length} of ${totalTargets}` : null}>
            {/* Four periods are worth seeing at once; keyed on the URL's value
                so Clear and Back redraw it. */}
            <Segmented
              key={`period:${period ?? ""}`}
              label="Period"
              name="period"
              submitOnChange
              defaultValue={period ?? ""}
              options={[
                { value: "", label: "All periods" },
                ...PERIODS.map((p) => ({ value: p, label: p[0]!.toUpperCase() + p.slice(1) })),
              ]}
            />
            <FilterMenu
              submitOnChange
              clearLabel="Clear filters"
              defaultValue={{ whose: whose ?? "" }}
              facets={[
                {
                  name: "whose",
                  label: "Whose",
                  anyLabel: "Everyone",
                  options: [
                    { value: "team", label: "Team" },
                    ...reps.map((u) => ({ value: u.id, label: u.name ?? u.email, avatar: true })),
                  ],
                },
              ]}
            />
          </ListFilterBar>

          {shown.length === 0 ? (
            filtered ? (
              <EmptyState
                filtered
                title="No targets match"
                hint="Nothing set for that period and scope yet."
                action={
                  <LinkButton href="/settings/targets" size="sm">
                    Show all targets
                  </LinkButton>
                }
              />
            ) : ordered.length > 0 ? (
              <EmptyState
                filtered
                title="Nothing on this page"
                hint={`${ordered.length} periods are recorded, this page is past the end of them.`}
                action={
                  <LinkButton href="/settings/targets" size="sm">
                    Back to the first page
                  </LinkButton>
                }
              />
            ) : (
              <EmptyState
                fox="hop"
                title="No targets yet"
                hint="Set the team's first one with Set a revenue target; the dashboard's Team attainment tile fills in as soon as you do."
              />
            )
          ) : (
            <div className="space-y-6">
              {shown.map((group) => (
                <section key={`${group.period}|${group.periodStart}|${group.currency}`}>
                  <h4 className="mb-3 flex flex-wrap items-baseline gap-x-2 text-sm font-semibold text-foreground">
                    <span className="capitalize">{group.period}</span>
                    {/* As stored: re-snapping it under today's financial year
                        would relabel a target saved under the previous one. */}
                    <span className="text-muted-foreground tabular-nums">{formatDate(group.periodStart)}</span>
                    <span className="text-xs font-medium text-muted-foreground">
                      {group.currency}
                    </span>
                  </h4>
                  <FluidStageBars
                    rows={group.rows.map((target) => ({
                      label: target.ownerId
                        ? (nameOf.get(target.ownerId) ?? target.ownerId)
                        : "Team",
                      value: Number(target.targetValueCentimes),
                      valueLabel: formatCentimes(target.targetValueCentimes, target.currency),
                    }))}
                  />
                </section>
              ))}
            </div>
          )}

          {/* Counting periods, not targets, so the default "1–12 of 47" line
              would be measuring the wrong thing. */}
          <Pager
            path="/settings/targets"
            param="page"
            page={page}
            pageSize={PAGE_SIZE}
            total={ordered.length}
            shown={shown.length}
            label={
              shown.length > 0
                ? `Periods ${(page - 1) * PAGE_SIZE + 1}–${(page - 1) * PAGE_SIZE + shown.length} of ${ordered.length}`
                : `${ordered.length} periods`
            }
          />

          <p className="mt-5 text-xs text-muted-foreground">
            Attainment against these is on the{" "}
            <Link href="/dashboard?view=overview" className="inline-flex items-center gap-0.5 font-medium text-accent-700 hover:underline">
              dashboard
              <ArrowUpRight className="size-3" aria-hidden />
            </Link>
            .
          </p>
        </SettingsSection>
      </SettingsStack>
    </div>
  );
}
