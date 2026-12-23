import { Suspense } from "react";
import { CalendarClock } from "lucide-react";
import { getLocale, getTranslations } from "next-intl/server";
import { originFor } from "@codefox/shared/apps/registry.ts";
import { formatDateTime } from "@/components/ui";
import { db } from "@/db/client";
import { arcticMeetingLinkFromPayload } from "@/lib/arctic-display";
import { nextMeeting } from "@/modules/integrations/arctic/booking";
import { FromApp } from "@brand/react/OtherApp";

export function NextMeeting(props: { contactId: string; dealId?: string }) {
  return (
    <Suspense fallback={null}>
      <Fact {...props} />
    </Suspense>
  );
}

async function Fact(props: { contactId: string; dealId?: string }) {
  const [t, locale, meeting] = await Promise.all([getTranslations("offerMeeting"), getLocale(), nextMeeting(db, props)]);
  if (!meeting) return null;
  const arctic = arcticMeetingLinkFromPayload(meeting.payload, originFor("recall", process.env));
  return (
    <span className="inline-flex flex-wrap items-center gap-x-1.5 font-medium text-foreground">
      <CalendarClock size={13} aria-hidden />
      <a href={`#activity-${meeting.id}`} className="hover:text-accent-700">
        {t("next", { when: formatDateTime(meeting.at, locale), title: meeting.title })}
      </a>
      {arctic ? (
        <FromApp app="recall" href={arctic}>{t("openInArctic")}</FromApp>
      ) : null}
    </span>
  );
}
