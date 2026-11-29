import { getTranslations } from "next-intl/server";
import { Loading, Skeleton } from "@brand/react/Skeleton";
import { PageHeading } from "../../_heading";
import { Section } from "../../_parts";
import { Line } from "../../_skeletons";

/**
 * The referral form is an embedded frame in one card, with what happens next
 * beside it. Outlined at the frame's own height with the frame's own field
 * outline, so the page lands on it and the frame then lands on that (Corwin).
 * It was a 480px block where the frame is 70% of the screen.
 */
export default async function PortalNewLeadLoading() {
  const t = await getTranslations("portal");
  return (
    <Loading>
      <div className="space-y-6">
        <PageHeading title={t("uploadTitle")} subtitle={t("uploadSubtitle")} />
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
          <section className="fx-card overflow-hidden p-0">
            {/* `FramedForm` before its frame has loaded (framed-form.tsx). */}
            <div className="relative grid h-[70svh] min-h-[560px] place-items-center px-6">
              <div className="w-full max-w-sm space-y-5">
                {[0, 1, 2, 3].map((i) => (
                  <div key={i} className="space-y-2">
                    <Skeleton width={96} height={10} />
                    <Skeleton height={38} />
                  </div>
                ))}
                <Skeleton width={128} height={38} />
              </div>
            </div>
            <p className="border-t border-border px-5 py-3 text-xs text-muted-foreground">
              {t("uploadNotShowing")} <span className="font-medium text-[var(--fx-accent-ink)]">{t("uploadOpenInNewTab")}</span>
            </p>
          </section>
          <Section title={t("howNextTitle")} className="self-start">
            <ol className="space-y-3 px-5 py-4">
              {[null, t("howNext2"), t("howNext3")].map((line, i) => (
                <li key={i} className="flex gap-3 text-sm">
                  <span className="grid size-6 shrink-0 place-items-center rounded-full bg-[var(--fx-accent-soft)] text-xs font-semibold text-[var(--fx-accent-ink)]">
                    {i + 1}
                  </span>
                  {/* The first step names a date, which is the page's to work out. */}
                  {line ? <span className="pt-0.5 text-muted-foreground">{line}</span> : <Line className="min-w-0 flex-1 pt-0.5" width="90%" />}
                </li>
              ))}
            </ol>
            <p className="border-t border-border px-5 py-3 text-xs text-muted-foreground">
              {t("uploadFooter")} <span className="font-medium text-[var(--fx-accent-ink)]">{t("navReferrals")}</span>.
            </p>
          </Section>
        </div>
      </div>
    </Loading>
  );
}
