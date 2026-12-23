import { Suspense } from "react";
import { getLocale, getTranslations } from "next-intl/server";
import { Alert } from "@brand/react/Notice";
import { AppAction, FromApp } from "@brand/react/OtherApp";
import { formatDateTime } from "@/components/ui";
import { db } from "@/db/client";
import { capeCallsWaiting, capeCallUrl, capeFollowUpsUrl } from "@/modules/integrations/cape/follow-ups";

/**
 * A missed call Cape recorded makes no task in Fennec, so this says it is being handled, and by whom. Read
 * behind its own boundary, so a slow Cape never holds the record; nothing is drawn while Cape is not
 * linked or nothing waits.
 */
export function CapeWaitingNotice({ subject }: { subject: { contactId: string } | { dealId: string } }) {
  return (
    <Suspense fallback={null}>
      <Waiting subject={subject} />
    </Suspense>
  );
}

async function Waiting({ subject }: { subject: { contactId: string } | { dealId: string } }) {
  const waiting = await capeCallsWaiting(db, subject);
  if (waiting.length === 0) return null;
  const [t, locale] = await Promise.all([getTranslations("capeWaiting"), getLocale()]);
  const url = capeFollowUpsUrl();
  return (
    <Alert
      tone="warning"
      role="note"
      title={t("title", { count: waiting.length })}
      action={
        url ? (
          <AppAction app="cape" size="sm" href={url}>
            {t("open")}
          </AppAction>
        ) : undefined
      }
    >
      <ul className="grid gap-1">
        {waiting.map((call) => (
          <li key={call.callId}>
            <FromApp app="cape" href={capeCallUrl(call.callId)}>{formatDateTime(call.at, locale)}</FromApp>
            {": "}
            {call.state === "claimed" ? (call.takenBy ? t("takenBy", { name: call.takenBy }) : t("taken")) : call.state === "open" ? t("notTaken") : t("unknown")}
          </li>
        ))}
      </ul>
    </Alert>
  );
}
