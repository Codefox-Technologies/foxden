import Link from "next/link";
import { THead, TBody, Tr } from "@brand/react/Table";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import { AppLabel } from "@/components/app-mark";
import { Badge, Bar, Card, Mono, TableWrap, Td, Th } from "@/components/ui";
import { db } from "@/db/client";
import { configuredProviders } from "@/config/env";
import { loadStoredProviderKeys, type StoredProviderKeys } from "@/modules/llm/keys";
import { DEFAULT_LIMITS, listAppLimits } from "@/modules/llm/limits";
import type { AppLimits } from "@/modules/llm/limits";
import { listRoutingPolicy, resolveRouting } from "@/modules/llm/policy";
import { EVALUATION_REQUIRED, listEvaluatedModels } from "@/modules/llm/evaluated";
import { usageByApp } from "@/modules/llm/queries";
import { loadSuiteReadiness } from "@/modules/llm/readiness";
import { configuredApps } from "@/lib/configured-apps";
import { CONSOLE_APP_IDS, CONSOLE_APPS } from "@/lib/console-apps";
import { loadTierRows, type TierRow } from "./app-routing";
import { EvaluatedModels } from "./evaluated-models";
import { formatMicroUsd } from "./format";

/** The window a monthly spend ceiling is read against. */
const LIMIT_WINDOW_DAYS = 30;

/**
 * Whether each product's AI would work with the keys there are, for the Set up card on the AI page. Only the
 * products this server has: Admin itself and the products installed beside it (`configuredApps`).
 */
export function loadReadiness(storedKeys: StoredProviderKeys) {
  return loadSuiteReadiness(db, configuredProviders(storedKeys), configuredApps());
}

/**
 * How AI is set up for every product, read in one place: the ceilings in force, which model serves each tier, and
 * the models an owner vouched for. A product's own ceilings and routing are edited on its page, opened from its
 * name. Each part loads what it shows, so the AI page no longer pays for them.
 */
export async function AiLimitsAndModels({ canWrite }: { canWrite: boolean }) {
  const storedKeys = await loadStoredProviderKeys(db);
  const configured = configuredProviders(storedKeys);
  // Only what this server has: Admin itself and the products installed beside it, the People table's columns
  // (`configuredApps`). A product that is not installed has no row on any of these cards; one that is added gets one.
  const apps = configuredApps();
  const [byApp, byToday, routingPolicy, appLimits, evaluatedModels, requiredPairs] = await Promise.all([
    usageByApp(db, { windowDays: LIMIT_WINDOW_DAYS }),
    // The rolling 24h the daily call ceiling is actually compared against.
    usageByApp(db, { windowDays: 1 }),
    listRoutingPolicy(db),
    listAppLimits(db),
    listEvaluatedModels(db).then((rows) => rows.filter((row) => apps.includes(row.app))),
    Promise.all(EVALUATION_REQUIRED.filter((pair) => apps.includes(pair.app)).map(async (pair) => ({ ...pair, model: (await resolveRouting(db, pair.app, pair.tier)).model }))),
  ]);

  // Every tier each product uses, resolved the way the gateway resolves them. Editing is per app, on /usage/<app>.
  const routing = await Promise.all(ROUTABLE_APPS.filter((appId) => apps.includes(appId)).map(async (appId) => ({ app: appId, tiers: await loadTierRows(db, appId, routingPolicy, configured) })));

  // Each of them gets a row, not just the ones with a configured limit: an operator asking "can Fennec still call
  // the gateway?" needs an answer for every product here. The apps with no row show their effective defaults.
  const configuredLimits = new Map(appLimits.map((row) => [row.app, row]));
  const callsToday = new Map(byToday.map((row) => [row.app, row.calls]));
  const limitRows: { app: AppId; limits: AppLimits; spendMicroUsd: number; dailyCalls: number }[] = CONSOLE_APPS.filter((suiteApp) => apps.includes(suiteApp.id)).map((suiteApp) => ({
    app: suiteApp.id,
    limits: configuredLimits.get(suiteApp.id) ?? DEFAULT_LIMITS,
    spendMicroUsd: byApp.find((row) => row.app === suiteApp.id)?.costMicroUsd ?? 0,
    dailyCalls: callsToday.get(suiteApp.id) ?? 0,
  }));

  return (
    <>
      <Card title="Ceilings">
        {/* Stacked on a phone: the product and its switch on one line, the two meters under it, each named by the
            table's own column labels since a bare bar means nothing. */}
        <TableWrap stack>
          <caption className="sr-only">Ceilings: whether AI is on for each product, and how much of its limits it has used.</caption>
          <THead>
            <Tr>
              <Th>Product</Th>
              <Th className="fit">Status</Th>
              <Th width="12rem">Calls today</Th>
              <Th width="12rem">Spend, 30 days</Th>
            </Tr>
          </THead>
          <TBody>
            {limitRows.map(({ app, limits, spendMicroUsd, dailyCalls }) => (
              <Tr key={app}>
                <Td className="fx-cell-primary">
                  <AppLink appId={app} />
                  {!limits.configured && <span className="block text-xs text-faint-fg">default limits</span>}
                </Td>
                <Td className="fx-cell-end">
                  {limits.enabled ? <Badge tone="good">On</Badge> : <Badge tone="bad">Off</Badge>}
                </Td>
                <Td>
                  <MeterCell
                    value={dailyCalls}
                    max={limits.dailyCallLimit}
                    format={(n) => n.toLocaleString()}
                  />
                </Td>
                <Td>
                  <MeterCell
                    value={spendMicroUsd}
                    max={limits.monthlySpendLimitMicroUsd}
                    format={formatMicroUsd}
                  />
                </Td>
              </Tr>
            ))}
          </TBody>
        </TableWrap>
      </Card>

      <Card title="Routing">
        <TableWrap stack>
          <caption className="sr-only">Routing: the model that answers each kind of request for each product right now.</caption>
          <THead>
            <Tr>
              <Th>Product</Th>
              <Th>Models</Th>
            </Tr>
          </THead>
          <TBody>
            {routing.map(({ app, tiers }) => (
              <Tr key={app}>
                <Td className="fx-cell-primary">
                  <AppLink appId={app} />
                </Td>
                <Td>{tiers.length === 0 ? <span className="text-xs text-muted-fg">Does not use AI</span> : <TierModels tiers={tiers} />}</Td>
              </Tr>
            ))}
          </TBody>
        </TableWrap>
      </Card>

      <EvaluatedModels rows={evaluatedModels} required={requiredPairs} canWrite={canWrite} apps={apps} />
    </>
  );
}

/** A product's name as a link to its own gateway page, where its ceilings and routing are edited. */
export function AppLink({ appId }: { appId: AppId }) {
  return (
    <Link
      href={`/usage/${appId}`}
      className="inline-flex rounded-sm underline-offset-4 hover:underline focus-visible:underline"
    >
      <AppLabel appId={appId} />
    </Link>
  );
}

/**
 * The tiers one product uses, a line each: the model in force. Only what differs from the plain case is marked: a
 * model somebody chose, and one whose provider has no key.
 */
function TierModels({ tiers }: { tiers: TierRow[] }) {
  return (
    <ul className="grid gap-1">
      {tiers.map((row) => (
        <li key={row.tier} className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="w-20 text-xs text-muted-fg">{row.tier}</span>
          <Mono>{row.model}</Mono>
          {row.overridden && <Badge tone="brand">chosen</Badge>}
          {row.provider && !row.keySet && <Badge tone="warn">no key</Badge>}
        </li>
      ))}
    </ul>
  );
}

/**
 * Usage against a ceiling: the number, the ceiling, and how close they are.
 *
 * The console used to print the limit in one column and the spend in another,
 * which showed both numbers and answered neither question an operator actually
 * has: is this app about to start getting 429s. Amber at 80% is early enough to
 * act on, red at 100% is the refusal itself.
 */
function MeterCell({
  value,
  max,
  format,
  uncappedLabel,
}: {
  value: number;
  max: number | null;
  format: (n: number) => string;
  uncappedLabel?: string;
}) {
  if (max === null) {
    return (
      <div className="space-y-1.5">
        <div className="nums text-xs text-muted-fg">
          {format(value)} <span className="text-faint-fg">/ {uncappedLabel ?? "uncapped"}</span>
        </div>
      </div>
    );
  }

  const ratio = max > 0 ? value / max : 0;
  const tone = ratio >= 1 ? "bad" : ratio >= 0.8 ? "warn" : "brand";
  // Colour is never the only cue (WCAG 1.4.1): at the two thresholds that mean
  // something the cell says so in words, so the state survives grayscale.
  const note = ratio >= 1 ? "at limit" : ratio >= 0.8 ? "near limit" : null;

  return (
    <div className="space-y-1.5">
      <div className="nums text-xs text-muted-fg">
        {format(value)} <span className="text-faint-fg">/ {format(max)}</span>
        {note && <span className={`ml-1.5 ${ratio >= 1 ? "text-bad" : "text-warn"}`}>{note}</span>}
      </div>
      <Bar value={value} max={max} tone={tone} />
    </div>
  );
}

/** Apps a routing policy can name: every app id the console shows, derived rather than listed. A policy row is a
 *  database key, not a hyperlink, so it can be written for an app that has no deployment yet; the hand-written
 *  list once left out `corsac`, so an operator could not route its traffic at all. */
const ROUTABLE_APPS: readonly AppId[] = CONSOLE_APP_IDS;
