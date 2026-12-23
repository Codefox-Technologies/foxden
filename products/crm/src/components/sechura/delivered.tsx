import { getLocale, getTranslations } from "next-intl/server";
import { formatDate } from "@/components/ui";
import { db } from "@/db/client";
import { deliveredSince } from "@/modules/integrations/sechura/work";
import { AppRecord } from "@brand/react/OtherApp";

/** What was finished for the client in Sechura since the win, the latest by name, and what is still open. */
export async function DeliveredRow({ companyId, userId, since }: { companyId: string; userId: string; since: Date }) {
  const [t, locale, view] = await Promise.all([getTranslations("sechura"), getLocale(), deliveredSince(db, { companyId, userId, since })]);
  if (!("finished" in view) || (!view.finished && !view.open)) return null;
  return (
    <div className="px-5 py-3">
      <AppRecord app="sechura" name={t("delivered", { count: view.finished })} detail={t("deliveredOpen", { open: view.open, late: view.late })} />
      {view.latest.length ? (
        <ul className="mt-1 space-y-0.5 pl-9 text-xs">
          {view.latest.map((record) => (
            <li key={record.id}>
              <a href={record.url} target="_blank" rel="noopener noreferrer" className="underline-offset-2 hover:underline">{record.title || t("untitled")}</a>
              <span className="text-muted-foreground"> · {formatDate(record.at, locale)}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
