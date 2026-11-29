import { notFound } from "next/navigation";
import { EVALUATION_REQUIRED, listEvaluatedModels } from "@/modules/llm/evaluated";
import { StatTile } from "@brand/react/feedback";
import { WorkspaceHeader } from "@/components/workspace";
import { AppLabel } from "@/components/app-mark";
import { productName } from "@/lib/workspace-products";
import { Badge } from "@/components/ui";
import { db } from "@/db/client";
import { loadStoredProviderKeys } from "@/modules/llm/keys";
import { configuredProviders, llmGatewayEnabled } from "@/config/env";
import { requireAdmin } from "@/lib/session";
import { maySetUp } from "@/modules/signin/demo-door";
import { resolveAppLimits } from "@/modules/llm/limits";
import { listRoutingPolicy } from "@/modules/llm/policy";
import { usageByApp } from "@/modules/llm/queries";
import { AppCeilingsCard, AppRoutingCard, GatewayNotConfigured } from "../app-controls";
import { loadTierRows, parseUsageApp } from "../app-routing";
import { EvaluatedModels, evaluatedKey } from "../evaluated-models";
import { formatMicroUsd } from "../format";

export const metadata = { title: "AI" };
export const dynamic = "force-dynamic";

/**
 * One product's corner of the AI gateway, in the order a person decides: whether it may use AI and how much (the
 * ceilings), which model answers each kind of request (the routing), and last, in a closed section, the models an
 * owner vouched for. Each shows what is in force and saves where it is shown.
 *
 * This is where the controls live, not on `/usage`: the app is fixed by the URL, the forms are prefilled, and a
 * tier that is not overridden is a row like any other, so an owner sees what they are changing.
 *
 * Plain server-rendered forms, so the page works without scripts like the rest
 * of the console. The `[app]` segment is checked against `APP_IDS`; anything
 * else is a 404 rather than a page about a product that does not exist.
 */
export default async function UsageAppPage({ params }: { params: Promise<{ app: string }> }) {
  const admin = await requireAdmin();
  const app = parseUsageApp((await params).app);
  if (!app) notFound();

  const back = { href: "/usage", label: "AI" };
  const storedKeys = await loadStoredProviderKeys(db);
  if (!llmGatewayEnabled(storedKeys)) {
    return (
      <div className="admin-page">
        <WorkspaceHeader back={back} title={productName(app)} description="Limits and models for this product." />
        <GatewayNotConfigured />
      </div>
    );
  }

  const canWrite = maySetUp(admin);
  const configured = configuredProviders(storedKeys);

  const [limits, byApp30, byApp1, policy, evaluatedModels] = await Promise.all([
    resolveAppLimits(db, app),
    usageByApp(db, { windowDays: 30 }),
    // The rolling 24h the daily call ceiling is compared against, as on /usage.
    usageByApp(db, { windowDays: 1 }),
    listRoutingPolicy(db),
    listEvaluatedModels(db),
  ]);
  const tiers = await loadTierRows(db, app, policy, configured);

  const spendMicroUsd = byApp30.find((row) => row.app === app)?.costMicroUsd ?? 0;
  const callsToday = byApp1.find((row) => row.app === app)?.calls ?? 0;

  // This app's evaluated marks, and the model each of its pairs that needs one
  // routes to now (read off the tier rows, so it is the same answer the
  // routing card shows).
  const appMarks = evaluatedModels.filter((row) => row.app === app);
  const markedModels = new Set(evaluatedModels.map((row) => evaluatedKey(row.app, row.tier, row.model)));
  const requiredPairs = EVALUATION_REQUIRED.filter((pair) => pair.app === app).map((pair) => ({
    ...pair,
    model: tiers.find((row) => row.tier === pair.tier)?.model ?? "",
  }));

  const dailyRatio = limits.dailyCallLimit > 0 ? callsToday / limits.dailyCallLimit : 0;
  const spendRatio = limits.monthlySpendLimitMicroUsd > 0 ? spendMicroUsd / limits.monthlySpendLimitMicroUsd : 0;
  const toneFor = (ratio: number) => (ratio >= 1 ? "danger" : ratio >= 0.8 ? "warning" : "neutral");

  return (
    <div className="admin-page">
      <WorkspaceHeader
        back={back}
        title={<AppLabel appId={app} />}
        description="What it may spend, and which model answers."
        state={<Badge tone={limits.enabled ? "good" : "bad"} dot>{limits.enabled ? "AI on" : "AI off"}</Badge>}
      />

      <div className="grid grid-cols-2 gap-3 sm:gap-4">
        <StatTile
          label="Spend, 30 days"
          value={formatMicroUsd(spendMicroUsd)}
          tone={toneFor(spendRatio)}
          hint={`of ${formatMicroUsd(limits.monthlySpendLimitMicroUsd)} cap`}
        />
        <StatTile
          label="Calls today"
          value={callsToday.toLocaleString()}
          tone={toneFor(dailyRatio)}
          hint={`of ${limits.dailyCallLimit.toLocaleString()} a day`}
        />
      </div>

      <AppCeilingsCard app={app} limits={limits} canWrite={canWrite} />

      <AppRoutingCard
        app={app}
        tiers={tiers}
        configured={configured}
        markedModels={markedModels}
        canWrite={canWrite}
      />

      <EvaluatedModels rows={appMarks} required={requiredPairs} canWrite={canWrite} app={app} />
    </div>
  );
}
