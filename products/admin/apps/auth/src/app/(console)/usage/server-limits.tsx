import { CardBody } from "@brand/react/Card";
import { FormGrid } from "@brand/react/FormLayout";
import { updateLlmDeploymentLimitsAction } from "@/app/(console)/actions";
import { ActionForm } from "@/components/action-form";
import { Bar, Card, Field, Input } from "@/components/ui";
import type { DeploymentLimits } from "@/modules/llm/limits";
import { formatMicroUsd } from "./format";

export function ServerLimits({
  limits,
  spendMicroUsd,
  canWrite,
}: {
  limits: DeploymentLimits;
  spendMicroUsd: number;
  canWrite: boolean;
}) {
  const usd = (micro: number | null) => (micro === null ? "" : (micro / 1_000_000).toFixed(2));
  const hint = (plan: number | null, fallback: string, format: (n: number) => string) =>
    plan === null ? `Blank uses ${fallback}.` : `Blank uses the plan's ${format(plan)}, which is also the most.`;
  return (
    <Card id="limits" title="Limits" subtitle="For each person and the whole server, across every product. A product's own are on its page.">
      <CardBody>
        <div className="mb-4 max-w-sm">
          <div className="mb-1 text-xs text-muted-fg">Whole server, spend over 30 days</div>
          <MeterCell value={spendMicroUsd} max={limits.totalMonthlySpendLimitMicroUsd} format={formatMicroUsd} uncappedLabel="no total" />
        </div>
        {canWrite ? (
          <ActionForm action={updateLlmDeploymentLimitsAction} submitLabel="Save limits" tone="primary">
            <FormGrid columns={3}>
              <Field label="Calls per person per day" hint={hint(limits.plan.personDailyCallLimit, "1,000", (n) => n.toLocaleString())}>
                <Input name="personDailyCallLimit" type="number" min={1} step={1} max={limits.plan.personDailyCallLimit ?? undefined} defaultValue={limits.configured ? limits.personDailyCallLimit : undefined} placeholder={String(limits.personDailyCallLimit)} />
              </Field>
              <Field label="Spend per person, 30 days (USD)" hint={hint(limits.plan.personMonthlySpendLimitMicroUsd, "$100", formatMicroUsd)}>
                <Input name="personMonthlySpendLimitUsd" type="number" min="0.01" step="0.01" max={usd(limits.plan.personMonthlySpendLimitMicroUsd) || undefined} defaultValue={limits.configured ? usd(limits.personMonthlySpendLimitMicroUsd) : undefined} placeholder={usd(limits.personMonthlySpendLimitMicroUsd)} />
              </Field>
              <Field label="Whole server spend, 30 days (USD)" hint={hint(limits.plan.totalMonthlySpendLimitMicroUsd, "no total", formatMicroUsd)}>
                <Input name="totalMonthlySpendLimitUsd" type="number" min="0.01" step="0.01" max={usd(limits.plan.totalMonthlySpendLimitMicroUsd) || undefined} defaultValue={limits.configured ? usd(limits.totalMonthlySpendLimitMicroUsd) : undefined} placeholder={usd(limits.totalMonthlySpendLimitMicroUsd) || "no total"} />
              </Field>
            </FormGrid>
          </ActionForm>
        ) : (
          <dl className="grid gap-4 text-sm sm:grid-cols-3">
            <div><dt className="text-xs text-muted-fg">Calls per person per day</dt><dd className="mt-1">{limits.personDailyCallLimit.toLocaleString()}</dd></div>
            <div><dt className="text-xs text-muted-fg">Spend per person, 30 days</dt><dd className="mt-1">{formatMicroUsd(limits.personMonthlySpendLimitMicroUsd)}</dd></div>
            <div><dt className="text-xs text-muted-fg">Whole server spend, 30 days</dt><dd className="mt-1">{limits.totalMonthlySpendLimitMicroUsd === null ? "No total" : formatMicroUsd(limits.totalMonthlySpendLimitMicroUsd)}</dd></div>
          </dl>
        )}
      </CardBody>
    </Card>
  );
}

/** Amber at 80% is early enough to act on; at 100% calls are refused. */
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
  // Colour is never the only cue (WCAG 1.4.1): at both thresholds the cell says so in words.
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
