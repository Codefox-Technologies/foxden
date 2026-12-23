
import { IdentCell, THead, TBody, Tr } from "@brand/react/Table";
import Link from "next/link";
import { EmptyState, StatTile } from "@brand/react/feedback";
import { Alert } from "@brand/react/Notice";
import { SegmentedLinks } from "@brand/react/SegmentedLinks";
import { AppLabel, appDisplayName } from "@/components/app-mark";
import { Bar, Card, TableWrap, Td, Th } from "@/components/ui";
import { WorkspaceHeader } from "@/components/workspace";
import { db } from "@/db/client";
import { configuredProviders, llmGatewayEnabled, llmGatewayKillSwitch, providerEnvKeys } from "@/config/env";
import { configuredApps } from "@/lib/configured-apps";
import { listProviderKeys, loadStoredProviderKeys, type ProviderKeyRow } from "@/modules/llm/keys";
import { requireAdmin } from "@/lib/session";
import { isDemoVisitor, maySetUp } from "@/modules/signin/demo-door";
import { DemoKeepsOff } from "@/components/server-actions-off";
import { anyProviderForModel } from "@/modules/llm/pricing";
import { PROVIDERS, providerSpec } from "@/modules/llm/providers";
import {
  fillDailySeries,
  usageByApp,
  usageByDay,
  usageByModel,
  usageByProvider,
  usageTotals,
} from "@/modules/llm/queries";
import { resolveDeploymentLimits } from "@/modules/llm/limits";
import { loadSuiteReadiness, type SuiteReadinessRow } from "@/modules/llm/readiness";
import { formatMicroUsd } from "./format";
import { SpendTrend } from "@/components/spend-trend";
import { ProviderKeys } from "./provider-keys";
import { Readiness, readinessSummary } from "./readiness-card";
import { ServerLimits } from "./server-limits";

export const metadata = { title: "AI" };
export const dynamic = "force-dynamic";

/** The two gap alerts are said only when there is a gap, and never hidden when there is one. */
export default async function UsagePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const admin = await requireAdmin();
  // The demo shows its spend and providers and adds or removes no key.
  const canWrite = maySetUp(admin);
  const [storedKeys, keyRows] = await Promise.all([loadStoredProviderKeys(db), listProviderKeys(db)]);
  const switchedOff = llmGatewayKillSwitch();
  const providers = { rows: keyRows, envKeys: providerEnvKeys(), canWrite, disabled: switchedOff };

  if (!llmGatewayEnabled(storedKeys)) {
    return (
      <div className="admin-page">
        <WorkspaceHeader title="AI" description={switchedOff ? "AI is switched off for this server." : "Connect a provider to turn on AI."} />
        {isDemoVisitor(admin) && <DemoKeepsOff />}
        <SetUp {...providers} readiness={null} />
      </div>
    );
  }

  const params = await searchParams;

  // Matched against the allowlist, never parsed: the value reaches a date computation in every query on this
  // page. An unknown one falls back to the default.
  const windowDays = WINDOWS.find((days) => String(days) === params.days) ?? DEFAULT_WINDOW;

  const [totals, byApp, byModel, byDay, readiness, limits, spent] = await Promise.all([
    usageTotals(db, { windowDays }),
    usageByApp(db, { windowDays }),
    usageByModel(db, { windowDays }),
    usageByDay(db, { windowDays }),
    loadSuiteReadiness(db, configuredProviders(storedKeys), configuredApps()),
    resolveDeploymentLimits(db),
    // What the server's own limit is compared against, whatever window the page shows.
    usageTotals(db, { windowDays: 30 }),
  ]);
  const unpriced = totals.unpricedCalls > 0 ? (await usageByProvider(db, { windowDays })).filter((row) => row.unpricedCalls > 0) : [];

  // The v1 contract carries no caller identity, so a window where NOTHING resolved is the contract, not a broken
  // mapping. Amber only for the mixed case, which proves a mapping gap.
  const attributedCalls = totals.calls - totals.unresolvedAttributionCalls;
  const attributionIsGap = totals.unresolvedAttributionCalls > 0 && attributedCalls > 0;

  const ready = readinessSummary(readiness);
  const toFix = ready.blocked.length + ready.attention.length;
  const tiles = ready.used.length > 0 ? 3 : 2;

  return (
    <div className="admin-page">
      <WorkspaceHeader
        title="AI"
        description="Spend on AI, and what it runs on."
        actions={
          <SegmentedLinks
            size="sm"
            label="Time window"
            value={String(windowDays)}
            href={(value) => (value === String(DEFAULT_WINDOW) ? "/usage" : `/usage?days=${value}`)}
            options={WINDOWS.map((days) => ({ value: String(days), label: `${days}d` }))}
          />
        }
      />
      {isDemoVisitor(admin) && <DemoKeepsOff />}

      <div className={`grid grid-cols-2 gap-3 sm:gap-4 ${tiles === 3 ? "sm:grid-cols-3" : "sm:grid-cols-2"}`}>
        <StatTile label="Spend" value={formatMicroUsd(totals.costMicroUsd)} tone="accent" hint={`last ${windowDays} days`} />
        <StatTile
          label="Calls"
          value={totals.calls.toLocaleString()}
          hint={`${totals.succeededCalls.toLocaleString()} answered, ${totals.failedCalls.toLocaleString()} failed`}
        />
        {ready.used.length > 0 && (
          <div className="col-span-2 sm:col-span-1">
            <StatTile
              label="Products ready"
              value={`${ready.ready.length} of ${ready.used.length}`}
              tone={ready.blocked.length > 0 ? "danger" : ready.attention.length > 0 ? "warning" : "neutral"}
              hint={readyHint(ready.blocked, ready.attention)}
              href={toFix > 0 ? "#setup" : undefined}
            />
          </div>
        )}
      </div>

      {attributionIsGap && (
        <Alert tone="warning" title={`${totals.unresolvedAttributionCalls.toLocaleString()} calls are not tied to a person`}>
          Admin could not match their caller. The spend is counted.
        </Alert>
      )}
      {totals.unpricedCalls > 0 && (
        <Alert tone="warning" title={`${totals.unpricedCalls.toLocaleString()} calls have no price`}>
          Admin has no price for the model, so spend is lower than the real bill.
          {unpriced.length > 0 && ` ${unpriced.length === 1 ? "Provider" : "Providers"}: ${unpricedProviders(unpriced)}.`}
        </Alert>
      )}

      {totals.calls === 0 ? (
        <Card>
          <EmptyState bare title={`No AI calls in the last ${windowDays} days`} />
        </Card>
      ) : (
        <>
          <Card title="Daily spend">
            <SpendTrend series={fillDailySeries(byDay, windowDays)} />
          </Card>

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <Card title="By product">
              <TableWrap narrow>
                <caption className="sr-only">Spend by product.</caption>
                <THead>
                  <Tr>
                    <Th>Product</Th>
                    <Th numeric>Calls</Th>
                    <Th numeric width="9rem">
                      Spend
                    </Th>
                  </Tr>
                </THead>
                <TBody>
                  {byApp.map((row) => (
                    <Tr key={row.app}>
                      <Td>
                        <Link className="admin-text-link" href={`/usage/${row.app}`}><AppLabel appId={row.app} /></Link>
                      </Td>
                      <Td numeric>{row.calls.toLocaleString()}</Td>
                      <Td>
                        <SpendCell value={row.costMicroUsd} total={totals.costMicroUsd} />
                      </Td>
                    </Tr>
                  ))}
                </TBody>
              </TableWrap>
            </Card>

            <Card title="By model">
              <TableWrap narrow>
                <caption className="sr-only">Spend by model, with the provider under each.</caption>
                <THead>
                  <Tr>
                    <Th>Model</Th>
                    <Th numeric>Calls</Th>
                    <Th numeric width="9rem">
                      Spend
                    </Th>
                  </Tr>
                </THead>
                <TBody>
                  {byModel.map((row) => {
                    const vendor = anyProviderForModel(row.model);
                    return (
                      <Tr key={row.model}>
                        <Td>
                          <IdentCell
                            title={row.model}
                            sub={vendor ? PROVIDERS[vendor].label : <span className="text-warn">no longer in the model table</span>}
                          />
                        </Td>
                        <Td numeric>{row.calls.toLocaleString()}</Td>
                        <Td>
                          <SpendCell value={row.costMicroUsd} total={totals.costMicroUsd} />
                        </Td>
                      </Tr>
                    );
                  })}
                </TBody>
              </TableWrap>
            </Card>
          </div>
        </>
      )}

      <SetUp {...providers} readiness={readiness} />
      <ServerLimits limits={limits} spendMicroUsd={spent.costMicroUsd} canWrite={canWrite} />
    </div>
  );
}

const WINDOWS = [7, 30, 90] as const;
const DEFAULT_WINDOW = 30;

function SetUp({
  rows,
  envKeys,
  canWrite,
  disabled,
  readiness,
}: {
  rows: ProviderKeyRow[];
  envKeys: readonly string[];
  canWrite: boolean;
  disabled: boolean;
  /** Null while AI is off: every product would read as blocked for the same reason. */
  readiness: SuiteReadinessRow[] | null;
}) {
  return (
    <Card id="setup" title="Set up">
      <ProviderKeys rows={rows} envKeys={envKeys} canWrite={canWrite} disabled={disabled} />
      {readiness && <Readiness rows={readiness} />}
    </Card>
  );
}

function readyHint(blocked: SuiteReadinessRow[], attention: SuiteReadinessRow[]): string {
  if (blocked.length > 0) return `${namesOf(blocked)} blocked`;
  if (attention.length > 0) return `${namesOf(attention)} ${attention.length === 1 ? "needs" : "need"} attention`;
  return "every product can run AI";
}

function namesOf(rows: SuiteReadinessRow[]): string {
  const names = rows.map((row) => appDisplayName(row.app));
  return names.length <= 2 ? names.join(" and ") : `${names.slice(0, 2).join(", ")} and ${names.length - 2} more`;
}

function unpricedProviders(rows: { provider: string }[]): string {
  return rows.map((row) => providerSpec(row.provider)?.label ?? "unknown").join(", ");
}

function SpendCell({ value, total }: { value: number; total: number }) {
  return (
    <div className="space-y-1.5">
      <div className="nums text-right text-sm text-fg">
        {formatMicroUsd(value)}
        {total > 0 && (
          <span className="ml-1.5 text-xs text-muted-fg">
            {Math.round((value / total) * 100)}%
          </span>
        )}
      </div>
      <Bar value={value} max={total} />
    </div>
  );
}
