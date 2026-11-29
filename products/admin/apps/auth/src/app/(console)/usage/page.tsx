
import { IdentCell, THead, TBody, Tr } from "@brand/react/Table";
import Link from "next/link";
import { buttonClass } from "@brand/react/controls";
import { EmptyState, StatTile } from "@brand/react/feedback";
import { Icon } from "@brand/react/icons";
import { Alert } from "@brand/react/Notice";
import { SegmentedLinks } from "@brand/react/SegmentedLinks";
import { appDisplayName } from "@/components/app-mark";
import { Bar, Card, TableWrap, Td, Th } from "@/components/ui";
import { WorkspaceHeader } from "@/components/workspace";
import { db } from "@/db/client";
import { llmGatewayEnabled, llmGatewayKillSwitch, providerEnvKeys } from "@/config/env";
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
import type { SuiteReadinessRow } from "@/modules/llm/readiness";
import { formatMicroUsd } from "./format";
import { SpendTrend } from "@/components/spend-trend";
import { ProviderKeys } from "./provider-keys";
import { Readiness, readinessSummary } from "./readiness-card";
import { AppLink, loadReadiness } from "./setup-sections";

export const metadata = { title: "AI" };
export const dynamic = "force-dynamic";

/**
 * The admin LLM gateway's usage dashboard, in two halves.
 *
 * **Spend**: what the products spent on AI and where it went, by product and by model, the vendor shown under
 * each model. **Set up**: the providers AI runs on and whether each product can run with them. An operator opens
 * this page far more often to read the first than to change the second, so the second is folded until it holds
 * something wrong. The ceilings and routing are edited on each product's page (`/usage/<app>`).
 *
 * Fetches every query concurrently: these are independent aggregates over one table, and awaiting them in turn
 * would make the page's load time their sum for no reason.
 *
 * **The two gap alerts are said only when there is a gap**, but never hidden when there is one: each names a
 * specific kind of hole in this data, and burying either is how a dashboard trains an operator not to notice the
 * estate quietly grew a fifth model nobody priced.
 */
export default async function UsagePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const admin = await requireAdmin();
  // The playground's shared demo shows its AI spend and providers and adds or removes no key (`maySetUp`).
  const canWrite = maySetUp(admin);
  const [storedKeys, keyRows] = await Promise.all([loadStoredProviderKeys(db), listProviderKeys(db)]);
  const switchedOff = llmGatewayKillSwitch();
  const providers = { rows: keyRows, envKeys: providerEnvKeys(), canWrite, disabled: switchedOff };

  if (!llmGatewayEnabled(storedKeys)) {
    // AI is off: the providers are where it is turned on, so nothing stands above them, and a readiness list would
    // only say the same thing for every product.
    return (
      <div className="admin-page">
        <WorkspaceHeader title="AI" description={switchedOff ? "AI is switched off for this server." : "Connect a provider to turn on AI."} />
        {isDemoVisitor(admin) && <DemoKeepsOff />}
        <SetUp {...providers} readiness={null} />
      </div>
    );
  }

  const params = await searchParams;

  // Resolved against the allowlist rather than parsed: `windowDays` reaches a date computation that feeds every
  // query on this page, and an arbitrary number from the query string is not something to hand it. An unrecognized
  // value falls back to the default rather than erroring: a mistyped URL should show the normal page, not a
  // stack trace.
  const windowDays = WINDOWS.find((days) => String(days) === params.days) ?? DEFAULT_WINDOW;

  const [totals, byApp, byModel, byDay, readiness] = await Promise.all([
    usageTotals(db, { windowDays }),
    usageByApp(db, { windowDays }),
    usageByModel(db, { windowDays }),
    usageByDay(db, { windowDays }),
    loadReadiness(storedKeys),
  ]);
  // Whose calls have no price: asked only when there are any.
  const unpriced = totals.unpricedCalls > 0 ? (await usageByProvider(db, { windowDays })).filter((row) => row.unpricedCalls > 0) : [];

  // Attribution can only *fail* where it could have worked. The v1 gateway contract carries no caller identity at
  // all (`complete/route.ts` passes `externalUserId: null` on every call), so a window where NOTHING resolved is
  // the contract, not a broken `app_identities` mapping, and flagging it amber every single day is how a dashboard
  // teaches an operator to ignore its own alarms. Amber is reserved for the mixed case, which is the only one that
  // proves a mapping gap rather than a missing wire field.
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

      {/* Two across on a phone, as on the overview. What is not ready is a tile because it is the one figure here a
          person acts on: it leads to the Set up card below. */}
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

      {/* The two gaps in this data, said only when there is one: a quiet page is the normal state. */}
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
                        <AppLink appId={row.app} />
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
                          {/* The provider is the model's second line. A model that left the pricing table has none,
                              and says so. */}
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
    </div>
  );
}

/** The windows this page offers. An allowlist rather than a free number,
 *  because the value reaches a date computation feeding every query here. */
const WINDOWS = [7, 30, 90] as const;
const DEFAULT_WINDOW = 30;

/**
 * The second half: the providers AI runs on, then whether each product can run with them. One card, so the page is
 * spend and set-up and nothing between. `#setup` leads to it from the Products ready tile; `#providers`, which other
 * pages link to, is the providers part inside it.
 */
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
  /** Null while AI is off: every product would read as blocked for the same reason, which the providers already say. */
  readiness: SuiteReadinessRow[] | null;
}) {
  return (
    <Card
      id="setup"
      title="Set up"
      actions={
        readiness && (
          <Link href="/settings/models" className={buttonClass({ variant: "ghost", size: "sm" })}>
            Limits and models
            <Icon name="arrow-right" />
          </Link>
        )
      }
    >
      <ProviderKeys rows={rows} envKeys={envKeys} canWrite={canWrite} disabled={disabled} />
      {readiness && <Readiness rows={readiness} />}
    </Card>
  );
}

/** The Products ready tile's one line: who cannot run AI, or who needs a look, or that nobody does. */
function readyHint(blocked: SuiteReadinessRow[], attention: SuiteReadinessRow[]): string {
  if (blocked.length > 0) return `${namesOf(blocked)} blocked`;
  if (attention.length > 0) return `${namesOf(attention)} ${attention.length === 1 ? "needs" : "need"} attention`;
  return "every product can run AI";
}

/** "Fennec", "Fennec and Cape", or "Fennec, Cape and 2 more". */
function namesOf(rows: SuiteReadinessRow[]): string {
  const names = rows.map((row) => appDisplayName(row.app));
  return names.length <= 2 ? names.join(" and ") : `${names.slice(0, 2).join(", ")} and ${names.length - 2} more`;
}

/** The providers whose calls went unpriced, as the alert names them. A model that left the pricing table has none. */
function unpricedProviders(rows: { provider: string }[]): string {
  return rows.map((row) => providerSpec(row.provider)?.label ?? "unknown").join(", ");
}

/**
 * Amount and share in ONE column, for the two tables that live in half-width
 * cards.
 *
 * Four columns do not fit a card in a two-column grid at the widths that grid
 * applies at, and the one that gets clipped is the last one, so the choice is
 * between a permanently cut-off column and folding the share into the number it
 * is a share of. They are the same fact, and reading "$1.07" directly above
 * "59%" needs no column header to connect them.
 */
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
