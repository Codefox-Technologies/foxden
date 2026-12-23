import { Suspense, type ReactNode } from "react";
import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import { and, desc, eq, gt, ne } from "drizzle-orm";
import { RecordCard } from "@/components/record/parts";
import { formatDate } from "@/components/ui";
import { db } from "@/db/client";
import { deals } from "@/db/schema";
import { companySupport } from "@/modules/integrations/culpeo/support";
import { DeliveredRow } from "@/components/sechura/delivered";
import { AppRecord } from "@brand/react/OtherApp";

/**
 * A won opportunity that renews: when, what the client got since the win, and the next opportunity one press away.
 * What was finished is the work boards' to say and how support went is Culpeo's, each asked as the person looking and never
 * kept; one that is not linked, does not answer or shows this person nothing has no line, and holds nothing up.
 */
export async function RenewalCard({ deal, days, userId, actions }: {
  deal: { id: string; companyId: string | null; renewsOn: string; since: Date };
  /** To the day it renews, from today; negative once it has passed. */
  days: number;
  userId: string;
  actions: ReactNode;
}) {
  const [t, locale, underWay] = await Promise.all([
    getTranslations("deals.page.renews"),
    getLocale(),
    deal.companyId
      ? db.select({ id: deals.id, title: deals.title }).from(deals)
          .where(and(eq(deals.companyId, deal.companyId), ne(deals.id, deal.id), eq(deals.status, "open"), gt(deals.createdAt, deal.since)))
          .orderBy(desc(deals.createdAt)).limit(1)
      : [],
  ]);
  const date = formatDate(deal.renewsOn, locale);
  return (
    <RecordCard id="renewal" title={days < 0 ? t("passed", { days: -days, date }) : t("in", { days, date })} head={<div className="flex flex-wrap items-center gap-2">{actions}</div>}>
      <div className="divide-y divide-border/60">
        {underWay[0] ? (
          <p className="px-5 py-3 text-sm">
            {t("underWay")} <Link href={`/deals/${underWay[0].id}`} className="font-medium underline-offset-2 hover:underline">{underWay[0].title}</Link>
          </p>
        ) : null}
        {deal.companyId ? (
          <>
            <Suspense fallback={null}>
              <DeliveredRow companyId={deal.companyId} userId={userId} since={deal.since} />
            </Suspense>
            <Suspense fallback={null}>
              <SupportRow companyId={deal.companyId} userId={userId} since={deal.since} />
            </Suspense>
          </>
        ) : null}
      </div>
    </RecordCard>
  );
}

async function SupportRow({ companyId, userId, since }: { companyId: string; userId: string; since: Date }) {
  const [t, view] = await Promise.all([getTranslations("deals.page.renews"), companySupport(db, companyId, userId, { since })]);
  if (view.state !== "answered" || view.started === undefined || (!view.started && !view.open)) return null;
  return (
    <AppRecord
      app="communications"
      className="px-5 py-3"
      name={t("support", { count: view.started })}
      detail={t("supportOpen", { count: view.open })}
      href={view.conversations.find((c) => c.status !== "resolved")?.url}
    />
  );
}
