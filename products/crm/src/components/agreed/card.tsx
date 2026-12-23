import { Suspense } from "react";
import Link from "next/link";
import { Mail } from "lucide-react";
import { getLocale, getTranslations } from "next-intl/server";
import { RecordCard } from "@/components/record/parts";
import { Badge, formatDate } from "@/components/ui";
import { db } from "@/db/client";
import { MAIL_OFF_COPY } from "@codefox/shared/email/outcome.ts";
import { Popup } from "@/components/popup";
import { features } from "@/config/env";
import { requireUser } from "@/lib/session";
import { meetingsAgreed, type AgreedItem, type AgreedMeeting, type AgreedOn } from "@/modules/meetings/agreed";
import { brandOn, followUpDraft, followUpRecipients, nextOn } from "@/modules/meetings/follow-up";
import type { Translate } from "@/modules/proposals/quote-print";
import { FollowUpForm } from "./follow-up";
import { MakeTaskButton } from "./make-task";
import { FromApp } from "@brand/react/OtherApp";

/**
 * Read from Arctic as the page opens, else as the meeting arrived. What the client took on is theirs and
 * gets no button. Behind its own boundary, so a slow Arctic never holds the deal, and drawn only when a
 * meeting agreed something.
 */
export function AgreedCard({ on }: { on: AgreedOn }) {
  return (
    <Suspense fallback={null}>
      <Agreed on={on} />
    </Suspense>
  );
}

async function Agreed({ on }: { on: AgreedOn }) {
  const meetings = await meetingsAgreed(db, on);
  if (meetings.length === 0) return null;
  const [t, locale, me, brand, next] = await Promise.all([getTranslations("agreed"), getLocale(), requireUser(), brandOn(db, on), nextOn(db, on)]);
  const draft = async (m: AgreedMeeting) => {
    const about = { sender: me.name, seller: brand?.name ?? "", next };
    const to = await followUpRecipients(db, on, m.guests);
    return to.map((p) => ({ ...p, ...followUpDraft(m, { ...about, firstName: p.firstName }, t as unknown as Translate) }));
  };
  const drafts = new Map(await Promise.all(meetings.map(async (m) => [m.meetingId, await draft(m)] as const)));
  const line = (meetingId: string, item: AgreedItem) => (
    <li key={item.key} className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1 py-2">
      <div className="min-w-0 flex-1">
        <p className={`text-sm break-words ${item.done ? "text-muted-foreground line-through" : ""}`}>{item.text}</p>
        <p className="mt-0.5 text-xs text-muted-foreground">
          {[item.colleague?.name ?? item.owner, item.due ? t("due", { date: formatDate(`${item.due}T12:00:00Z`, locale) }) : null, item.done ? t("doneInArctic") : null]
            .filter(Boolean)
            .join(" · ")}
        </p>
      </div>
      {item.theirs ? null : item.task ? (
        <Link href={`/tasks/${item.task.id}`} className="text-xs font-medium text-accent-700 hover:underline">
          {item.task.done ? t("taskDone") : t("taskMade")}
        </Link>
      ) : item.taskedOnArrival ? (
        <span className="text-xs text-muted-foreground">{t("taskedOnArrival")}</span>
      ) : item.done ? null : item.onBoard ? (
        <span className="text-xs text-muted-foreground">{t("onBoard")}</span>
      ) : (
        <MakeTaskButton on={on} meetingId={meetingId} itemKey={item.key} label={t("makeTask")} hint={t("makeTaskFor", { text: item.text })} done={t("made")} failed={t("failed")} />
      )}
    </li>
  );
  return (
    <RecordCard id="agreed" title={t("title")}>
      <ul className="max-h-[520px] divide-y divide-border/60 overflow-y-auto overscroll-contain">
        {meetings.map((m) => {
          const ours = m.items.filter((i) => !i.theirs);
          const theirs = m.items.filter((i) => i.theirs);
          return (
            <li key={m.meetingId} className="px-5 py-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="min-w-0 text-sm font-medium break-words">{m.title || t("untitled")}</p>
                <Badge tone="neutral">{m.source === "arctic" ? t("fromArctic") : t("asReceived")}</Badge>
              </div>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {formatDate(m.at, locale)}
                {m.arcticUrl ? (
                  <>
                    {" · "}
                    <FromApp app="recall" href={m.arcticUrl}>{t("openInArctic")}</FromApp>
                  </>
                ) : null}
              </p>
              <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
                {m.followedUp ? <span className="text-xs text-muted-foreground">{t("followUp.sentTo", { name: m.followedUp.to, date: formatDate(m.followedUp.at, locale) })}</span> : null}
                <Popup
                  size="sm"
                  label={m.followedUp ? t("followUp.again") : t("followUp.button")}
                  icon={<Mail className="size-3.5" aria-hidden />}
                  title={t("followUp.title", { title: m.title || t("untitled") })}
                  description={t("followUp.hint")}
                  dialogSize="lg"
                >
                  <FollowUpForm on={on} meetingId={m.meetingId} drafts={drafts.get(m.meetingId)!} again={m.followedUp !== null} answersTo={me.email} off={features.email() ? null : MAIL_OFF_COPY} />
                </Popup>
              </div>
              {ours.length > 0 ? <ul className="mt-1 divide-y divide-border/40">{ours.map((i) => line(m.meetingId, i))}</ul> : null}
              {theirs.length > 0 ? (
                <>
                  <p className="mt-2 text-xs font-medium text-muted-foreground">{t("theyWill")}</p>
                  <ul className="divide-y divide-border/40">{theirs.map((i) => line(m.meetingId, i))}</ul>
                </>
              ) : null}
            </li>
          );
        })}
      </ul>
    </RecordCard>
  );
}
