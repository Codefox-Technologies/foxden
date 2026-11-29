import { Loading, Skeleton } from "@brand/react/Skeleton";
import { HeadBand } from "@brand/react/Frame";
import { BackLinkSkeleton } from "@/components/list-skeleton";
import { SkeletonWords } from "@/components/skeleton-words";
import {
  COMPANY_SIZE_BUCKETS,
  DEPARTMENTS,
  MAIN_INDUSTRIES,
  SENIORITY_LEVELS,
} from "@/modules/integrations/lusha/prospect-filters";

// The page exists only with Lusha configured (it is a 404 without), so this
// is that page: the way back, the heading, then `ProspectPanel` before a
// search, in its own classes (Corwin). The filters' chips are fixed
// lists, so they are drawn as their own words in outline and wrap onto the
// rows the real ones take, at every width; the old outline was one generic
// card of seven lines, 500px shorter than the filters alone.
export default function LeadsProspectLoading() {
  return (
    <Loading>
      <div className="mx-auto w-full max-w-[1360px] space-y-5">
        <HeadBand composition="workspace">
          <BackLinkSkeleton width={54} />
          <div className="fx-page-head">
            <div className="fx-page-head-text">
              <div className="fx-page-title">
                <SkeletonWords>Prospect from Lusha</SkeletonWords>
              </div>
              <p className="fx-page-desc">
                <SkeletonWords>Search Lusha by ideal-customer profile, then import the people you pick as fresh, owned leads.</SkeletonWords>
              </p>
            </div>
          </div>
        </HeadBand>
        <div className="space-y-5">
          <section className="fx-card overflow-hidden">
            <Head title="Who to find" />
            <div className="space-y-5 p-5">
              <div className="grid gap-4 sm:grid-cols-2">
                {["Job titles", "Countries"].map((label) => (
                  <div key={label}>
                    <span className="mb-1 block text-xs font-medium">
                      <SkeletonWords>{label}</SkeletonWords>
                    </span>
                    <Skeleton height="var(--fx-control-h)" />
                  </div>
                ))}
              </div>
              <div className="grid gap-x-8 gap-y-5 lg:grid-cols-2">
                <Chips label="Seniority" options={SENIORITY_LEVELS.map((s) => s.label)} />
                <Chips label="Company size" options={COMPANY_SIZE_BUCKETS.map((b) => b.label)} />
                <Chips label="Department" options={[...DEPARTMENTS]} />
                <Chips label="Industry" options={[...MAIN_INDUSTRIES]} />
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-5 py-3.5">
              <p className="max-w-2xl text-xs">
                <SkeletonWords>
                  Titles &amp; countries are comma-separated; tick as many as you like in each list. Any combination works. Search costs a small per-page Lusha fee; revealing on import ~7 credits.
                </SkeletonWords>
              </p>
              <Skeleton width={136} height="var(--fx-control-h)" />
            </div>
          </section>
          <section className="fx-card overflow-hidden">
            <Head title="Candidates" />
            <div className="flex flex-col items-center px-6 py-12 text-center">
              <Skeleton width={44} height={44} pill className="mb-3" />
              <p className="text-sm font-semibold">
                <SkeletonWords>Search to see who matches</SkeletonWords>
              </p>
              <p className="mt-1 max-w-md text-xs">
                <SkeletonWords>
                  Lusha lists the people who fit your filters without revealing anyone. Nothing is added until you tick people and import them.
                </SkeletonWords>
              </p>
            </div>
          </section>
        </div>
      </div>
    </Loading>
  );
}

/** A card's head on its rule, the name in outline. */
function Head({ title }: { title: string }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 border-b border-border px-5 py-3.5">
      <div className="text-base font-semibold">
        <SkeletonWords>{title}</SkeletonWords>
      </div>
    </div>
  );
}

/** A `ChipGroup`: its label, then each chip in its own frame with its words in outline. */
function Chips({ label, options }: { label: string; options: string[] }) {
  return (
    <div>
      <div className="mb-1.5 text-xs font-medium">
        <SkeletonWords>{label}</SkeletonWords>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {options.map((option) => (
          <span key={option} className="rounded-full border border-border px-2.5 py-1 text-xs">
            <SkeletonWords>{option}</SkeletonWords>
          </span>
        ))}
      </div>
    </div>
  );
}
