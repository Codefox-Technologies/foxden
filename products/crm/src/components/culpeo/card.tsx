import { Suspense } from "react";
import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import { RecordCard } from "@/components/record/parts";
import { Badge, timeAgo, type BadgeTone } from "@/components/ui";
import { db } from "@/db/client";
import { companySupport, contactSupport, type SupportLine } from "@/modules/integrations/culpeo/support";
import { AppRecord } from "@brand/react/OtherApp";

type Subject = { contactId: string } | { companyId: string };

const STATUS_TONE: Record<SupportLine["status"], BadgeTone> = { open: "accent", waiting: "warning", resolved: "neutral" };

/**
 * No message is shown or fetched. Read behind its own boundary for the person looking, so a slow Culpeo
 * never holds the record. No card while Culpeo is off, does not answer or has none this person may open
 * there, and no skeleton: most records have none.
 */
export function SupportCard(props: { subject: Subject; userId: string }) {
  return (
    <Suspense fallback={null}>
      <Support {...props} />
    </Suspense>
  );
}

async function Support({ subject, userId }: { subject: Subject; userId: string }) {
  const ofCompany = "companyId" in subject;
  const [t, locale, view] = await Promise.all([
    getTranslations("support"),
    getLocale(),
    ofCompany ? companySupport(db, subject.companyId, userId) : contactSupport(db, subject.contactId, userId),
  ]);
  if (view.state !== "answered" || view.conversations.length === 0) return null;
  return (
    <RecordCard id="support" title={t("title")} head={view.open > 0 ? <Badge tone="accent">{t("openCount", { count: view.open })}</Badge> : null}>
      <ul className="max-h-[440px] divide-y divide-border/60 overflow-y-auto overscroll-contain">
        {view.conversations.map((c) => (
          <li key={c.id} className="px-5 py-3">
            <AppRecord
              app="communications"
              place={false}
              name={c.subject || t("noSubject")}
              state={<Badge tone={STATUS_TONE[c.status]}>{t(`status.${c.status}`)}</Badge>}
              detail={
                <>
                  {ofCompany && c.person ? (
                    <>
                      <Link href={`/contacts/${c.person.contactId}`} className="font-medium text-foreground hover:underline">{c.person.name}</Link>
                      {" · "}
                    </>
                  ) : null}
                  {c.assignee ? t("heldBy", { name: c.assignee }) : c.agent ? t("heldByAgent") : t("heldByNobody")}
                  {" · "}
                  {t("lastActivity", { when: timeAgo(c.lastActivityAt, locale) })}
                </>
              }
              href={c.url}
            />
          </li>
        ))}
      </ul>
      {view.more > 0 ? <p className="border-t border-border/60 px-5 py-3 text-xs text-muted-foreground">{t("more", { count: view.more })}</p> : null}
      {view.conversations.some((c) => !c.emailVerified) ? <p className="border-t border-border/60 px-5 py-3 text-xs text-muted-foreground">{t("unverified")}</p> : null}
    </RecordCard>
  );
}
