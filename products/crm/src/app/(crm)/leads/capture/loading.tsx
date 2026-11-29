import { getTranslations } from "next-intl/server";
import { Loading, Skeleton } from "@brand/react/Skeleton";
import { HeadBand } from "@brand/react/Frame";
import { features } from "@/config/env";
import { SkeletonWords } from "@/components/skeleton-words";

// The page awaits a live Lusha usage call, so it is the longest wait in the
// area; until this file existed the whole wait showed the leads LIST skeleton
// over what is a form. The page's own shape (Corwin): the heading on its
// one line, then `CaptureForm`'s two columns, the profile in the wide one and
// the card that saves it in the narrow one, in their own classes. Lusha
// changes the words (the line under the title, what saving does) and adds the
// credits left, and the server knows whether it is configured without asking
// anybody, so the outline is the state the page will show.
export default async function LeadsCaptureLoading() {
  const t = await getTranslations("leads.capture");
  const lusha = features.lusha();
  return (
    <Loading>
      <div className="mx-auto w-full max-w-[1360px] space-y-5">
        <HeadBand composition="workspace">
          <div className="fx-page-head">
            <div className="fx-page-head-text">
              <div className="fx-page-title">
                <SkeletonWords>Capture from LinkedIn</SkeletonWords>
              </div>
              <p className="fx-page-desc">
                <SkeletonWords>{lusha ? t("subtitleEnriched") : t("subtitle")}</SkeletonWords>
              </p>
            </div>
          </div>
        </HeadBand>
        <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_360px]">
          <div className="min-w-0 space-y-4">
            <section className="fx-card overflow-hidden">
              <div className="flex items-center gap-4 border-b border-border px-5 py-4">
                <Skeleton width={56} height={56} pill style={{ flex: "none" }} />
                <div className="min-w-0">
                  <div className="text-lg font-semibold">
                    <SkeletonWords>Jane Doe</SkeletonWords>
                  </div>
                  <p className="text-sm">
                    <SkeletonWords>Head of Operations · Company</SkeletonWords>
                  </p>
                </div>
              </div>
              <div className="px-5 py-1.5">
                <div className="flex flex-col gap-1 py-2.5 sm:flex-row sm:items-baseline sm:justify-between sm:gap-4">
                  <span className="text-xs">
                    <SkeletonWords>LinkedIn</SkeletonWords>
                  </span>
                  <span className="text-sm font-medium">
                    <SkeletonWords>linkedin.com/in/jane-doe-1a2b3c</SkeletonWords>
                  </span>
                </div>
              </div>
            </section>
          </div>
          <aside className="min-w-0">
            <section className="fx-card overflow-hidden">
              <div className="flex items-center gap-3 border-b border-border px-5 py-3.5">
                <div className="text-base font-semibold">
                  <SkeletonWords>Save to your CRM</SkeletonWords>
                </div>
              </div>
              <div className="space-y-3 px-5 py-4">
                <p className="text-sm">
                  <SkeletonWords>{lusha ? t("hintNewEnriched") : t("hintNew")}</SkeletonWords>
                </p>
                {lusha ? (
                  <p className="text-xs">
                    <SkeletonWords>1,000 Lusha credits left.</SkeletonWords>
                  </p>
                ) : null}
                <Skeleton height="var(--fx-control-h)" />
              </div>
            </section>
          </aside>
        </div>
      </div>
    </Loading>
  );
}
