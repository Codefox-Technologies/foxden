import { THead, TBody, Tr } from "@brand/react/Table";
import { EmptyState, StatTile } from "@brand/react/feedback";
import { SegmentedLinks } from "@brand/react/SegmentedLinks";
import { AppLabel, appDisplayName } from "@/components/app-mark";
import { SpendTrend } from "@/components/spend-trend";
import { Card, Mono, TableWrap, Td, Th } from "@/components/ui";
import { formatMicroUsd } from "@/app/(console)/usage/format";
import { db } from "@/db/client";
import { fillDailySeries, usageByApp, usageByDay, usageByModel, usageTotals } from "@/modules/llm/queries";
import { ProfileFrame, requireProfile, withFrom } from "../frame";

export const metadata = { title: "Your AI usage" };
export const dynamic = "force-dynamic";

const WINDOWS = ["7", "30", "90"] as const;
type Window = (typeof WINDOWS)[number];

/**
 * A person's own AI usage, every product's calls made for them: what Admin's gateway metered with their identity on
 * the row (`llm_usage.identity_id`, 0049). Only theirs, whatever their level: an Owner sees the estate on `/usage`.
 */
export default async function ProfileUsagePage({ searchParams }: { searchParams: Promise<{ from?: string; days?: string }> }) {
  const params = await searchParams;
  const profile = await requireProfile("/profile/usage", params.from);
  const window: Window = WINDOWS.includes(params.days as Window) ? (params.days as Window) : "30";
  const windowDays = Number(window);
  const options = { windowDays, identityId: profile.identityId };

  const [totals, byApp, byModel, byDay] = await Promise.all([
    usageTotals(db, options),
    usageByApp(db, options),
    usageByModel(db, options),
    usageByDay(db, options),
  ]);
  const top = byApp[0];

  return (
    <ProfileFrame profile={profile} tab="usage" from={params.from} wide>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-fg">The AI calls Foxden apps made for you, and what they cost.</p>
        <SegmentedLinks
          size="sm"
          label="Time window"
          value={window}
          href={(value) => withFrom(value === "30" ? "/profile/usage" : `/profile/usage?days=${value}`, params.from)}
          options={WINDOWS.map((value) => ({ value, label: `${value}d` }))}
        />
      </div>

      <div className="mt-4 grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        <StatTile label="Spend" value={formatMicroUsd(totals.costMicroUsd)} tone="accent" hint={`last ${windowDays} days`} />
        <StatTile
          label="Calls"
          value={totals.calls.toLocaleString()}
          hint={totals.failedCalls > 0 ? `${totals.failedCalls.toLocaleString()} did not answer` : "every one answered"}
        />
        <StatTile label="Products" value={byApp.length.toLocaleString()} hint="that used AI for you" />
        <StatTile
          label="Uses the most"
          value={top ? appDisplayName(top.app) : "Nothing yet"}
          hint={top ? `${top.calls.toLocaleString()} calls` : "No product has used AI for you in this period"}
        />
      </div>

      <div className="mt-6 grid gap-6">
        <Card title="Daily spend" subtitle="A day with no spend is drawn as a gap.">
          <SpendTrend series={fillDailySeries(byDay, windowDays)} />
        </Card>

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <Card title="By product" subtitle="Which product used AI for you.">
            {byApp.length === 0 ? (
              <EmptyState bare>No calls in this window.</EmptyState>
            ) : (
              <TableWrap narrow>
                <caption className="sr-only">Your AI calls by product.</caption>
                <THead>
                  <Tr>
                    <Th>Product</Th>
                    <Th className="text-right">Calls</Th>
                    <Th className="text-right">Spend</Th>
                  </Tr>
                </THead>
                <TBody>
                  {byApp.map((row) => (
                    <Tr key={row.app}>
                      <Td><AppLabel appId={row.app} /></Td>
                      <Td className="fx-num">{row.calls.toLocaleString()}</Td>
                      <Td className="fx-num">{formatMicroUsd(row.costMicroUsd)}</Td>
                    </Tr>
                  ))}
                </TBody>
              </TableWrap>
            )}
          </Card>

          <Card title="By model" subtitle="Which model answered.">
            {byModel.length === 0 ? (
              <EmptyState bare>No calls in this window.</EmptyState>
            ) : (
              <TableWrap narrow>
                <caption className="sr-only">Your AI calls by model.</caption>
                <THead>
                  <Tr>
                    <Th>Model</Th>
                    <Th className="text-right">Calls</Th>
                    <Th className="text-right">Spend</Th>
                  </Tr>
                </THead>
                <TBody>
                  {byModel.map((row) => (
                    <Tr key={row.model}>
                      <Td><Mono>{row.model}</Mono></Td>
                      <Td className="fx-num">{row.calls.toLocaleString()}</Td>
                      <Td className="fx-num">{formatMicroUsd(row.costMicroUsd)}</Td>
                    </Tr>
                  ))}
                </TBody>
              </TableWrap>
            )}
          </Card>
        </div>

        <p className="text-xs text-faint-fg">
          Counted from 16 November 2026, when Admin began recording whose call each one was. A call a product made with
          nobody behind it (a visitor&apos;s question to a support bot, a scheduled job) is not anyone&apos;s and is not here.
        </p>
      </div>
    </ProfileFrame>
  );
}
