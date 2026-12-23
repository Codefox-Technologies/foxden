import { Suspense } from "react";
import { getLocale, getTranslations } from "next-intl/server";
import { CalendarClock, Kanban, Users } from "lucide-react";
import { businessDateString } from "@/common/business-days";
import { RecordCard } from "@/components/record/parts";
import { formatDate } from "@/components/ui";
import { db } from "@/db/client";
import type { FennecWorkRecord } from "@codefox/shared/contracts/fennec-sechura.ts";
import { madeFromDeal, workOf } from "@/modules/integrations/sechura/work";
import { AppNote, AppRecord } from "@brand/react/OtherApp";

type Words = Awaited<ReturnType<typeof getTranslations<"sechura">>>;

/**
 * Asked as the page opens and as the person looking, so they see only what they would there; a company
 * that is no client there, or a person with no place there, gets no card. Behind its own boundary, so a
 * slow answer never holds the record, and with no skeleton, since most companies have none.
 */
export function WorkCard(props: { companyId: string | null; dealId?: string; userId: string }) {
  return (
    <Suspense fallback={null}>
      <Work {...props} />
    </Suspense>
  );
}

async function Work({ companyId, dealId, userId }: { companyId: string | null; dealId?: string; userId: string }) {
  const [t, locale, view, made] = await Promise.all([
    getTranslations("sechura"),
    getLocale(),
    companyId ? workOf(db, { companyId, userId }) : ({ state: "none" } as const),
    dealId ? madeFromDeal(db, { dealId, userId }) : null,
  ]);
  if (!made && (view.state === "off" || view.state === "none")) return null;
  if (!made && view.state === "silent") {
    return (
      <RecordCard id="work" title={t("title")}>
        <AppNote app="sechura" state="silent" className="px-5 py-4">{t("silent")}</AppNote>
      </RecordCard>
    );
  }
  const today = businessDateString();
  const linked = view.state === "linked" ? view : null;
  const fromDeal = new Set(made?.records.map((r) => r.id));
  const others = linked?.records.filter((r) => !fromDeal.has(r.id)) ?? [];
  const rows = (records: FennecWorkRecord[]) => (
    <ul className="max-h-[440px] divide-y divide-border/60 overflow-y-auto overscroll-contain">
      {records.map((record) => (
        <li key={record.id}>
          <WorkRow record={record} today={today} locale={locale} t={t} />
        </li>
      ))}
    </ul>
  );
  return (
    <RecordCard id="work" title={t("title")} head={linked ? <span className="text-xs text-muted-foreground">{t("account", { name: linked.account })}</span> : null}>
      {made ? (
        <>
          <p className="px-5 pt-4 text-xs font-medium text-muted-foreground">{t("fromDeal")}</p>
          {made.records.length ? rows(made.records) : null}
          {made.hidden ? <p className="px-5 pt-1 pb-4 text-sm text-muted-foreground">{t("fromDealHidden", { count: made.hidden })}</p> : null}
        </>
      ) : null}
      {made && others.length ? <p className="border-t border-border/60 px-5 pt-4 text-xs font-medium text-muted-foreground">{t("otherWork")}</p> : null}
      {others.length ? rows(others) : null}
      {linked && !made && others.length === 0 && linked.more === 0 ? <p className="px-5 py-4 text-sm text-muted-foreground">{t("empty")}</p> : null}
      {linked && linked.more > 0 ? <p className="border-t border-border/60 px-5 py-3 text-xs text-muted-foreground">{t("more", { count: linked.more })}</p> : null}
    </RecordCard>
  );
}

function WorkRow({ record, today, locale, t }: { record: FennecWorkRecord; today: string; locale: string; t: Words }) {
  const passed = record.due !== null && record.due < today;
  return (
    <AppRecord
      app="sechura"
      place={false}
      name={record.title || t("untitled")}
      href={record.url}
      className="px-5 py-3"
      detail={
        <span className="flex flex-wrap items-center gap-x-4 gap-y-1">
          {record.stage ? (
            <span className="inline-flex items-center gap-1">
              <Kanban size={12} aria-hidden />
              {record.board ? `${record.board}: ${record.stage}` : record.stage}
            </span>
          ) : record.board ? (
            <span>{record.board}</span>
          ) : null}
          <span className="inline-flex items-center gap-1">
            <Users size={12} aria-hidden />
            {record.people.length ? record.people.join(", ") : t("nobody")}
          </span>
          <span className={passed ? "inline-flex items-center gap-1 font-medium text-danger-700" : "inline-flex items-center gap-1"}>
            <CalendarClock size={12} aria-hidden />
            {record.due ? t(passed ? "wasDue" : "due", { date: formatDate(record.due, locale) }) : t("noDue")}
          </span>
        </span>
      }
    />
  );
}
