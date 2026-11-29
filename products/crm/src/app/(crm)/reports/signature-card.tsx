import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { CalendarClock, PenLine, Rocket } from "lucide-react";
import { db } from "@/db/client";
import { signatureToKickoff, type Half } from "@/modules/deals/signature-measure";
import { closingPaperWord } from "@/modules/paper/kinds";
import { Card, NoValue, formatDate } from "@/components/ui";
import { CardHead } from "./report-ui";
import { Clock, Num, TONE } from "./viz";
import type { ReportScope } from "./params";

/**
 * Play 18, W-8, on the Overview tab: days from a signed closing paper to the kickoff, in
 * two halves with different owners — our clicking (signature → confirmation)
 * and delivery's scheduling (confirmation → kickoff). One total would hide
 * which of them is slow. Won counts the deals won in the dates, the Overview's
 * Won summed over its pipelines.
 */
export async function SignatureCard({ scope }: { scope: ReportScope }) {
  const t = await getTranslations("reports.signature");
  const m = await signatureToKickoff(db, scope.window);
  // The closing paper in the team's word ("SOW" on Codefox's), across pipelines (polish).
  const paper = await closingPaperWord(db);
  const half = (h: Half) => (h.medianDays === null ? "—" : t("days", { n: h.medianDays }));

  // The two halves as one relay, each leg as long as its median (a leg with no
  // measure keeps a stub), so the slow half is the long one.
  const legs = [
    { key: "confirm", label: t("toConfirmation"), half: m.signatureToConfirmation, icon: CalendarClock },
    { key: "kickoff", label: t("toKickoff"), half: m.confirmationToKickoff, icon: Rocket },
  ];
  const longest = Math.max(1, ...legs.map((l) => l.half.medianDays ?? 0));
  const stops = [t("signed", { paper }), t("confirmed"), t("kickedOff")];

  return (
    <Card className="overflow-hidden">
      <CardHead icon={PenLine} title={t("title")} aside={<Clock>{t("aside")}</Clock>} />
      <div className="space-y-5 px-5 py-5">
        <p className="text-sm leading-relaxed">
          <Num href={scope.drill("won")}>{m.won}</Num> {t("won").toLowerCase()} · {t("withSignature", { n: m.withSignature, paper })} ·{" "}
          <strong className={m.kickoffWaiting > 0 ? "text-warning-700" : ""}>{m.kickoffWaiting}</strong> {t("waiting").toLowerCase()}
          {m.noKickoff > 0 ? ` (${t("noKickoff", { n: m.noKickoff })})` : ""}
        </p>
        {/* Nothing to measure is said by the line above; an empty relay would only repeat it. */}
        {legs.every((l) => l.half.medianDays === null) ? null : <div className="flex items-start" role="img" aria-label={legs.map((l) => `${l.label}: ${half(l.half)}`).join(", ")}>
          {legs.map((leg, i) => (
            <div key={leg.key} className="min-w-0" style={{ flexGrow: Math.max(0.25, (leg.half.medianDays ?? 0) / longest), flexBasis: 0 }}>
              <div className="flex items-center">
                <span aria-hidden className="size-3 shrink-0 rounded-full ring-2 ring-card" style={{ background: TONE.focus }} />
                <span aria-hidden className="h-1 flex-1" style={{ background: leg.half.medianDays === null ? TONE.rest : TONE.focus }} />
                {i === legs.length - 1 ? <span aria-hidden className="size-3 shrink-0 rounded-full ring-2 ring-card" style={{ background: TONE.focus }} /> : null}
              </div>
              <div className="mt-2 flex justify-between gap-2 text-xs text-muted-foreground">
                <span className="truncate">{stops[i]}</span>
                {i === legs.length - 1 ? <span className="truncate text-right">{stops[i + 1]}</span> : null}
              </div>
              <p className="mt-1 pr-3 text-sm" data-tip={`${half(leg.half)}\n${leg.label} · ${t("over", { n: leg.half.deals })}`} tabIndex={0}>
                <strong className="font-semibold">{half(leg.half)}</strong>{" "}
                <span className="text-xs text-muted-foreground">{leg.label} · {t("over", { n: leg.half.deals })}</span>
              </p>
            </div>
          ))}
        </div>}
      </div>
      {m.rows.length > 0 ? (
        <div className="border-t border-border">
          <CardHead
            level={3}
            title={t("deals")}
            aside={m.truncated ? <span className="text-xs text-muted-foreground">{t("listCapped")}</span> : null}
          />
          {/* The rows scroll inside the card under their own head. */}
          <div className="max-h-[420px] overflow-auto overscroll-contain">
            <table className="fx-table">
              <thead>
                <tr>
                  <th scope="col">{t("deal")}</th>
                  <th scope="col">{t("signed", { paper })}</th>
                  <th scope="col">{t("confirmed")}</th>
                  <th scope="col">{t("kickedOff")}</th>
                </tr>
              </thead>
              <tbody>
                {m.rows.map((r) => (
                  <tr key={r.dealId}>
                    <td className="font-medium">
                      <Link href={`/deals/${r.dealId}`} className="text-foreground hover:text-accent-700">{r.title}</Link>
                    </td>
                    {/* Each wait under the date it ends on, so every row is the same two lines. */}
                    <td className="tabular-nums">{r.sowSignedAt ? formatDate(r.sowSignedAt) : <NoValue />}</td>
                    <td className="tabular-nums">
                      {formatDate(r.wonAt)}
                      <span className="fx-cell-sub block text-xs text-muted-foreground">{r.signatureToConfirmationDays !== null ? t("days", { n: r.signatureToConfirmationDays }) : null}</span>
                    </td>
                    <td className="tabular-nums">
                      {r.kickoffDoneAt ? formatDate(r.kickoffDoneAt) : <NoValue />}
                      <span className="fx-cell-sub block text-xs text-muted-foreground">{r.kickoffDoneAt ? t("days", { n: r.confirmationToKickoffDays ?? 0 }) : null}</span>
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
