import type { LushaUsage } from "@/modules/integrations/lusha/client";

/** Compact Lusha credit balance + bar. Server component (pure markup) — the usage
 * is fetched on the page. Turns red when the balance runs low (≤15%). */
export function LushaCreditMeter({ usage }: { usage: LushaUsage }) {
  const pct = usage.total > 0 ? Math.round((usage.remaining / usage.total) * 100) : 0;
  const low = pct <= 15;
  return (
    <div className="py-4 pl-11">
      <div className="flex items-center justify-between text-sm">
        <span className="font-medium text-foreground">Credits</span>
        <span className={low ? "font-semibold text-danger-600" : "font-medium text-foreground"}>
          {usage.remaining.toLocaleString()}{" "}
          <span className="text-muted-foreground">of {usage.total.toLocaleString()} left</span>
        </span>
      </div>
      <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-secondary">
        <div
          className={`h-full rounded-full ${low ? "bg-destructive" : "bg-primary"}`}
          style={{ width: `${Math.max(2, pct)}%` }}
        />
      </div>
      <p className="mt-1.5 text-xs text-muted-foreground/70">
        {usage.used.toLocaleString()} used · enrichment ~7/contact · prospecting search ~2/page.
      </p>
    </div>
  );
}
