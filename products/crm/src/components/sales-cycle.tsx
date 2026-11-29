import { getLocale, getTranslations } from "next-intl/server";
import { db } from "@/db/client";
import type { Milestone } from "@/modules/milestones/service";
import { stepLabels } from "@/modules/milestones/pipeline-steps";
import { stepLines } from "@/modules/milestones/steps";
import { Badge, formatDate } from "@/components/ui";
import { RecordCard } from "@/components/record/parts";
import { VoidMilestoneForm } from "./void-milestone-form";

/**
 * The company page's Sales cycle box (Bastian's PRD of 5 October, section 5):
 * every step the company has reached, when and what proved it, so a person can
 * see why the numbers count it. One line per cycle and step: its earliest row
 * that counts (a step walked through stage by stage is proved several times),
 * with "+N" for the rest; a step whose rows are all voided shows as voided.
 * Admins get a Void action on a line that still counts, which voids every row
 * that counts for it, and every row through `list_milestones`. Drawn as a card
 * of the record pages (components/record).
 */
export async function SalesCycleCard({
  rows,
  isAdmin,
  path,
}: {
  rows: Array<Milestone & { voided: boolean }>;
  isAdmin: boolean;
  /** The page to refresh after a void. */
  path: string;
}) {
  // A pipeline's own steps are data, and so are their words (PROC-08).
  const [t, locale, words] = await Promise.all([getTranslations("milestones"), getLocale(), stepLabels(db)]);
  const cycles = new Set(rows.map((r) => r.cycle)).size;
  return (
    <RecordCard id="sales-cycle" title={t("title")}>
      {rows.length === 0 ? (
        <p className="px-5 py-4 text-sm text-muted-foreground">{t("empty")}</p>
      ) : (
        <ul className="divide-y divide-border/60">
          {stepLines(rows).map(({ row, more, ids }) => {
            const step = words.get(row.step) ?? (t.has(`steps.${row.step}`) ? t(`steps.${row.step}`) : row.step);
            const date = formatDate(row.happenedAt, locale);
            return (
              <li key={row.id} className="flex items-center gap-4 px-5 py-3 text-sm">
                <div className={row.voided ? "min-w-0 flex-1 text-muted-foreground" : "min-w-0 flex-1"}>
                  <span className={row.voided ? "line-through" : "font-medium"}>{step}</span>
                  {more > 0 ? (
                    <span className="ml-2 text-xs text-muted-foreground" title={t("moreRows", { n: more })}>
                      <span aria-hidden="true">+{more}</span>
                      <span className="sr-only">{t("moreRows", { n: more })}</span>
                    </span>
                  ) : null}
                  {cycles > 1 ? <span className="ml-2 text-xs text-muted-foreground">{t("cycle", { n: row.cycle })}</span> : null}
                  {row.voided && row.voidReason ? (
                    <span className="mt-0.5 block text-xs text-muted-foreground">{row.voidReason}</span>
                  ) : null}
                </div>
                <span className="w-28 shrink-0 text-xs tabular-nums text-muted-foreground">{date}</span>
                <span className="w-32 shrink-0 text-xs text-muted-foreground max-sm:hidden">
                  {t.has(`proofs.${row.proof}`) ? t(`proofs.${row.proof}`) : row.proof}
                </span>
                <span className="w-14 shrink-0 text-right">
                  {row.voided ? (
                    <Badge tone="neutral">{t("voided")}</Badge>
                  ) : isAdmin ? (
                    <VoidMilestoneForm milestoneIds={ids} path={path} step={step} date={date} />
                  ) : null}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </RecordCard>
  );
}
