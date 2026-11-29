"use client";

import type { ReactNode } from "react";
import { Skeleton } from "@brand/react/Skeleton";
import { SkeletonWords } from "@/components/skeleton-words";
import { OPTION_CARD, SOURCE_OPTIONS } from "./campaign-form";

/**
 * `CampaignForm` in outline, for New and Edit while they load (Corwin):
 * its six steps in their own classes, every fixed word (a step's line, a
 * chip, a pack and its description) drawn as itself in outline so each card
 * wraps to the height the form's does at every width, and a field a label
 * over a control at the control height. The old outline was three generic
 * cards, the first 141px short and the rest of a 2,900px form missing.
 */
export function CampaignFormSkeleton() {
  return (
    <div className="space-y-5">
      <Step n="1" title="Campaign basics" hint="Name the strategy and choose where qualified accounts enter sales.">
        <div className="grid gap-4 md:grid-cols-2">
          {[0, 1, 2, 3].map((i) => (
            <FieldSkeleton key={i} />
          ))}
        </div>
        <div className="mt-4">
          <FieldSkeleton area />
        </div>
      </Step>
      <Step n="2" title="Market" hint="No country is assumed. Choose the English-first markets and account shape explicitly.">
        <div className="grid gap-4 md:grid-cols-3">
          <FieldSkeleton area hint="Comma or line separated" />
          <FieldSkeleton area hint="Optional broader markets" />
          <div className="grid grid-cols-2 gap-3">
            {[0, 1, 2, 3].map((i) => (
              <FieldSkeleton key={i} />
            ))}
          </div>
        </div>
      </Step>
      <Step n="3" title="Signal packs" hint="Your ideal customer: what a prospect is scored against. Each pack is a family of concepts, each concept the terms that show it and the points it earns.">
        {/* The campaign's own packs, one closed row each, in outline. */}
        <div className="space-y-3">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} height={46} className="rounded-xl" />
          ))}
        </div>
      </Step>
      <Step n="4" title="Sources and budgets" hint="Adapters degrade independently.">
        <div className="grid gap-3 md:grid-cols-2">
          {SOURCE_OPTIONS.map(([key, label, hint]) => (
            <Option key={key} label={label} hint={hint}>
              <span className="mt-3 grid grid-cols-2 gap-2">
                <Skeleton height="var(--fx-control-h)" />
                <Skeleton height="var(--fx-control-h)" />
              </span>
            </Option>
          ))}
        </div>
        <div className="mt-4 rounded-xl border border-border px-4 py-3 text-sm">
          <div className="font-semibold">
            <SkeletonWords>Pre-launch estimate: 70 logical requests per run</SkeletonWords>
          </div>
          <p className="mt-1 text-xs">
            <SkeletonWords>
              English markets, structured provenance, no LinkedIn description fan-out. Enablement is blocked by missing market, sources, or signal packs.
            </SkeletonWords>
          </p>
        </div>
      </Step>
      <Step n="5" title="Decision policy" hint="Eligibility and identity are gates. They never add commercial priority points.">
        <div className="grid gap-4 md:grid-cols-3">
          {[0, 1, 2].map((i) => (
            <FieldSkeleton key={i} />
          ))}
        </div>
        <div className="mt-4 grid grid-cols-2 gap-3 md:grid-cols-5">
          {[0, 1, 2, 3, 4].map((i) => (
            <FieldSkeleton key={i} />
          ))}
        </div>
        <div className="mt-4 grid grid-cols-2 gap-4 md:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <FieldSkeleton key={i} />
          ))}
        </div>
      </Step>
      <Step n="6" title="Review and launch" hint="Start in dry-run. Source health, identity, geography and budget gates remain enforced server-side.">
        <div className="grid gap-3 sm:grid-cols-2">
          <Option label="Dry-run shadow mode" hint="Collect and score without releasing prospects to sales." />
          <Option label="Enable collection" hint="Run only after the strategy passes validation." />
        </div>
      </Step>
      <div className="fx-card sticky bottom-3 z-10 flex flex-wrap items-center gap-3 px-5 py-3 shadow-lg">
        <div className="ml-auto flex gap-2">
          <Skeleton width={70} height="var(--fx-control-h)" />
          <Skeleton width={160} height="var(--fx-control-h)" />
        </div>
      </div>
    </div>
  );
}

/** A step's card: the number in its disc and the name with its line beside it, on a rule, then the body. */
function Step({ n, title, hint, children }: { n: string; title: string; hint: string; children: ReactNode }) {
  return (
    <section className="fx-card overflow-hidden" aria-label={`Step ${n}`}>
      <div className="flex items-start gap-3 border-b border-border px-5 py-3.5">
        <Skeleton width={28} height={28} pill className="mt-0.5" style={{ flex: "none" }} />
        <div className="min-w-0">
          <div className="text-base font-semibold">
            <SkeletonWords>{title}</SkeletonWords>
          </div>
          <p className="mt-0.5 text-xs">
            <SkeletonWords>{hint}</SkeletonWords>
          </p>
        </div>
      </div>
      <div className="p-5">{children}</div>
    </section>
  );
}

/** A `Field`: the label's line over a control (a three-row box for a textarea), and its hint's words. */
function FieldSkeleton({ area = false, hint }: { area?: boolean; hint?: string }) {
  return (
    <div className="fx-field">
      <span className="fx-label">
        <span>
          <Skeleton width={88} height={12} style={{ display: "inline-block", verticalAlign: "middle" }} />
        </span>
      </span>
      <Skeleton height={area ? 85 : "var(--fx-control-h)"} />
      {hint ? (
        <p className="fx-hint">
          <SkeletonWords>{hint}</SkeletonWords>
        </p>
      ) : null}
    </div>
  );
}

/** An option card (`OPTION_CARD`): the box, then its name and line in outline. */
function Option({ label, hint, relaxed = false, children }: { label: string; hint: string; relaxed?: boolean; children?: ReactNode }) {
  return (
    <div className={OPTION_CARD}>
      {/* The checkbox: 13px wide, 16 tall. */}
      <span className="mt-1 h-4 w-[13px] shrink-0" />
      <span className="min-w-0 flex-1">
        <span className="text-sm font-medium">
          <SkeletonWords>{label}</SkeletonWords>
        </span>
        <span className={relaxed ? "mt-1 block text-xs leading-relaxed" : "mt-1 block text-xs"}>
          <SkeletonWords>{hint}</SkeletonWords>
        </span>
        {children}
      </span>
    </div>
  );
}
