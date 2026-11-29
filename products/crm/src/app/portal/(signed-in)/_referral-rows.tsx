import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { Avatar } from "@brand/react/Avatar";
import { Badge, formatDate } from "@/components/ui";
import { ON_HOLD, type RungWords } from "@/modules/portal/ladder";
import { isStalled, type PortalReferral } from "@/modules/portal/repository";
import { MiniJourney, journeySteps, standing } from "./_parts";

type Translate = (key: string, values?: Record<string, string | number>) => string;

/**
 * Referrals as rows a partner reads on any screen size: who (the company's
 * initials, the company and the person), where it is (the four steps at row
 * size and the step in words), and who looks after it at our end. The whole row
 * opens the referral.
 *
 * Synchronous on purpose, with the translator handed in: Home and Referrals
 * both draw it, and the deny-list test renders both pages to static markup,
 * which cannot wait on an async child.
 */
export function ReferralRows({ rows, words, t, stalledDays }: { rows: PortalReferral[]; words: RungWords; t: Translate; /** The team's `portal_stalled_days`. */ stalledDays: number }) {
  const phaseWord = (p: string) => t(`phases.${p}`);
  const rungWord = (s: string) => t(`rungs.${s}`);
  return (
    <ul className="divide-y divide-border">
      {rows.map((r) => {
        const steps = journeySteps(r, words, rungWord);
        const where = standing(steps, phaseWord);
        const who = r.companyName ?? (r.personName || "—");
        return (
          <li key={r.id}>
            <Link
              href={`/portal/referrals/${r.id}`}
              className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 px-5 py-3.5 transition-colors hover:bg-[var(--fx-surface-tint)] md:grid-cols-[auto_minmax(0,1.2fr)_minmax(0,1fr)_10rem_auto]"
            >
              <Avatar name={who} size="md" className="col-start-1 row-start-1" />
              <span className="col-start-2 row-start-1 min-w-0">
                <span className="block truncate text-sm font-semibold">{who}</span>
                <span className="block truncate text-xs text-muted-foreground">
                  {r.companyName ? r.personName : null}
                  <span className="md:hidden">{r.companyName ? " · " : ""}{where}</span>
                </span>
              </span>
              <span className="col-span-2 col-start-2 row-start-2 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 md:col-span-1 md:col-start-3 md:row-start-1">
                <MiniJourney steps={steps} label={where} />
                <span className="hidden truncate text-sm md:inline">{where}</span>
                {r.stage === ON_HOLD ? <Badge tone="warning">{t("rungs.on_hold")}</Badge> : null}
                {isStalled(r, stalledDays) ? (
                  <Badge tone="warning">{t("stillFor", { days: r.daysInStage ?? 0 })}</Badge>
                ) : null}
              </span>
              <span className="hidden text-xs text-muted-foreground md:col-start-4 md:row-start-1 md:block">
                {r.ownerName ? <span className="block truncate">{t("withContact", { name: r.ownerName })}</span> : null}
                <span className="block">{t("introducedOn", { date: formatDate(r.introducedOn) })}</span>
              </span>
              <ChevronRight className="col-start-3 row-start-1 size-4 text-muted-foreground md:col-start-5" aria-hidden />
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
