import { getTranslations } from "next-intl/server";
import { Loading, Skeleton } from "@brand/react/Skeleton";
import { BackLinkSkeleton } from "@/components/list-skeleton";
import { SkeletonWords } from "@/components/skeleton-words";
import styles from "@/components/record/record.module.css";
import modal from "@/components/modal.module.css";

// The page reads pipelines, contacts, users and settings before it can draw a
// single field, and the nearest skeleton was the deals BOARD: five scrolling
// columns of cards over what is one narrow form. This is the page's own shape,
// the way back, the header on its band, then the form's card (Corwin:
// each band at the page's own height). The header is `RecordHeader`'s classes
// with its words in outline (on a phone the 88px mark sits over the band and
// the name runs under it), and the form is `NewDealForm`'s sections, each
// field a label over a control at the control height.
export default async function NewDealLoading() {
  const t = await getTranslations("deals");
  return (
    <Loading>
      <div className="mx-auto w-full max-w-3xl space-y-6">
        <BackLinkSkeleton width={102} />
        <div className="fx-card overflow-hidden">
          <div className={styles.band} />
          <div className="px-5 pb-5 sm:px-6">
            <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
              <div className="flex min-w-0 grow basis-80 flex-col items-start gap-3 sm:flex-row sm:items-end sm:gap-4">
                <div className={styles.face}>
                  <Skeleton width={88} height={88} style={{ borderRadius: 20 }} />
                </div>
                <div className="min-w-0 pb-0.5">
                  <div className="text-xl font-semibold tracking-tight text-balance">
                    <SkeletonWords>{t("new.title")}</SkeletonWords>
                  </div>
                  <p className="mt-0.5 text-sm">
                    <SkeletonWords>{t("new.subtitle")}</SkeletonWords>
                  </p>
                </div>
              </div>
            </div>
          </div>
        </div>
        <div className="fx-card overflow-hidden">
          <div className="space-y-6 px-5 pt-5 sm:px-6 sm:pt-6">
            <Section>
              <FieldSkeleton />
              <div className="grid gap-3 sm:grid-cols-2">
                {/* The contact picker's cap note: an instance with more people than it lists has one. */}
                <FieldSkeleton hint={t("new.contactsCapped", { shown: 500, total: 523 })} />
                <FieldSkeleton />
              </div>
            </Section>
            <Section>
              <div className="grid gap-3 sm:grid-cols-2">
                <FieldSkeleton />
                <FieldSkeleton />
              </div>
            </Section>
            <div className="grid gap-6 sm:grid-cols-2">
              <Section>
                <FieldSkeleton />
              </Section>
              <Section>
                <FieldSkeleton />
              </Section>
            </div>
            <Section>
              <div className="sm:w-1/2 sm:pr-3">
                <FieldSkeleton />
              </div>
            </Section>
            <div className={`${modal.foot} -mx-5 border-t border-border px-5 py-4 sm:-mx-6 sm:px-6`}>
              <div className={modal.footRow}>
                <Skeleton width={70} height="var(--fx-control-h)" />
                <Skeleton width={145} height="var(--fx-control-h)" />
              </div>
            </div>
          </div>
        </div>
      </div>
    </Loading>
  );
}

/** A bar on a line of text, so the line (not the bar) sets the height. */
const ON_LINE = { display: "inline-block", verticalAlign: "middle" } as const;

/** A `FormSection`: its small-caps legend on its rule, then the fields. */
function Section({ children }: { children: React.ReactNode }) {
  return (
    <div className={modal.section}>
      <p className={modal.legend}>
        <span>
          <Skeleton width={72} height={10} style={ON_LINE} />
        </span>
      </p>
      {children}
    </div>
  );
}

/** A `Field`: the label's line over a control at the control height, and its hint's words when it has one. */
function FieldSkeleton({ hint }: { hint?: string }) {
  return (
    <div className="fx-field">
      <span className="fx-label">
        <span>
          <Skeleton width={96} height={12} style={ON_LINE} />
        </span>
      </span>
      <Skeleton height="var(--fx-control-h)" />
      {hint ? (
        <p className="fx-hint">
          <SkeletonWords>{hint}</SkeletonWords>
        </p>
      ) : null}
    </div>
  );
}
