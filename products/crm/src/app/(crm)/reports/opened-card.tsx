import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { CheckCheck, FileSignature } from "lucide-react";
import { db } from "@/db/client";
import { documentViewOutcomes, type Split } from "@/modules/document-views/measure";
import { Card, NoValue, timeAgo } from "@/components/ui";
import { Avatar } from "@brand/react/Avatar";
import { getSettings } from "@/modules/settings/registry";
import { DocumentViewWindowsSetting } from "../card-setting";
import { CardHead } from "./report-ui";
import { Clock, TONE } from "./viz";

/**
 * Play 15, V-8, on the Calls tab: documents a signer opened, whether somebody
 * rang within half an hour, and whether they signed within a day. The last
 * two, signed within a day when rung against when not, decide whether the
 * play is real, so they are drawn as a pair of bars on one scale.
 *
 * Its own window (the last 30 days by default) rather than the page's dates:
 * "signed within 24 hours of an open" needs the day after the range as much as
 * the range, and dates that cut that off would make every recent row look
 * unsigned. The three numbers are the team's (`document_view_windows`, the
 * configuration plan's Day 8), from the pencil beside the window.
 */
export async function OpenedCard() {
  const t = await getTranslations("reports.opened");
  const windows = (await getSettings(db)).documentViewWindows;
  const o = await documentViewOutcomes(db, { days: windows.days });
  const hours = o.signWithinHours;
  const pct = (n: number, of: number) => (of > 0 ? `${Math.round((n / of) * 100)}%` : "—");
  const kindLine = (kind: string, m: { signed: number; medianDays: number | null }) =>
    m.medianDays === null ? t("kindNone", { kind }) : t("kindDays", { kind, days: m.medianDays, n: m.signed });
  const signedLine = (s: Split) =>
    s.decided > 0 ? t("signedOf", { signed: s.signedWithin24h, of: s.decided, hours }) : t("tooSoon", { hours });

  // The pair the play lives or dies on, as two bars on one 0-100% scale.
  const pair = [
    { key: "called", label: t("signedCalled", { hours }), split: o.called, tone: TONE.focus },
    { key: "notCalled", label: t("signedNotCalled", { hours }), split: o.notCalled, tone: TONE.rest },
  ];

  return (
    <Card className="overflow-hidden">
      <CardHead icon={FileSignature} title={t("title")} aside={<><Clock>{t("aside", { days: o.days })}</Clock><DocumentViewWindowsSetting windows={windows} /></>} />
      <div className="space-y-4 px-5 py-5">
        <p className="text-sm leading-relaxed">
          <strong className="tabular-nums">{o.views}</strong> {t("opened").toLowerCase()} ({t("poppedUp", { n: o.pushed })}) ·{" "}
          <strong className="tabular-nums">{o.calledWithin30m}</strong> {t("rung", { minutes: o.callWithinMinutes }).toLowerCase()}, {t("ofOpened", { pct: pct(o.calledWithin30m, o.views) })}
        </p>
        <ul className="space-y-2">
          {pair.map((row) => {
            const share = row.split.decided > 0 ? row.split.signedWithin24h / row.split.decided : null;
            return (
              <li key={row.key} tabIndex={0} data-tip={`${pct(row.split.signedWithin24h, row.split.decided)}\n${row.label} · ${signedLine(row.split)}`}
                className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1.5 sm:grid-cols-[minmax(9rem,14rem)_1fr_7rem]">
                {/* Its hours are the team's, so on a phone the name wraps rather than losing its end. */}
                <span className="min-w-0 text-sm sm:truncate">{row.label}</span>
                <span aria-hidden className="order-last col-span-2 h-3 rounded-[4px] bg-secondary/50 sm:order-none sm:col-span-1">
                  {share !== null ? <span className="block h-full rounded-[4px]" style={{ width: `${Math.max(2, share * 100)}%`, background: row.tone }} /> : null}
                </span>
                <span className="text-right text-sm"><strong className="tabular-nums">{pct(row.split.signedWithin24h, row.split.decided)}</strong> <span className="text-xs text-muted-foreground">{signedLine(row.split)}</span></span>
              </li>
            );
          })}
        </ul>
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <CheckCheck size={14} aria-hidden className="shrink-0" />
          {t("sentToSigned", { kinds: Object.values(o.sentToSigned).map((m) => kindLine(m.label, m)).join(" · ") })}
        </p>
      </div>
      {o.rows.length > 0 ? (
        <div className="border-t border-border">
          <CardHead level={3} title={t("opens")} aside={o.truncated ? <span className="text-xs text-muted-foreground">{t("listCapped")}</span> : null} />
          {/* Every open the tiles count, scrolling inside the card under its own head. */}
          <div className="max-h-[440px] overflow-auto overscroll-contain">
            <table className="fx-table">
              <thead>
                <tr>
                  <th scope="col">{t("who")}</th>
                  <th scope="col">{t("document")}</th>
                  <th scope="col">{t("when")}</th>
                  <th scope="col">{t("rungAt")}</th>
                  <th scope="col">{t("signed")}</th>
                </tr>
              </thead>
              <tbody>
                {o.rows.map((r) => (
                  <tr key={r.activityId}>
                    <td className="font-medium">
                      <div className="flex min-w-0 items-center gap-2">
                        {r.who ? <Avatar name={r.who} size="sm" /> : null}
                        <div className="min-w-0">
                          {r.deal ? (
                            <Link href={`/deals/${r.deal.id}`} className="text-foreground hover:text-accent-700 hover:underline">{r.who ?? r.deal.title}</Link>
                          ) : r.who ?? <NoValue />}
                          {/* The opportunity under the person; kept empty where there is none, so rows stay one height. */}
                          <span className="fx-cell-sub block text-xs font-normal text-muted-foreground">{r.who ? r.deal?.title : null}</span>
                        </div>
                      </div>
                    </td>
                    <td>{r.documentTitle}</td>
                    <td className="tabular-nums">{timeAgo(r.viewedAt)}</td>
                    <td className="tabular-nums">
                      {r.calledAt ? t("minutesAfter", { n: Math.round((r.calledAt.getTime() - r.viewedAt.getTime()) / 60_000) }) : <NoValue />}
                    </td>
                    <td>
                      {r.signedWithin24h === true ? t("signedIn24h", { hours }) : r.signedAt ? t("signedLater") : r.signedWithin24h === null ? t("waiting", { hours }) : t("notSigned")}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}
    </Card>
  );
}
