"use client";

import { Segmented } from "@/packages/brand/react/Filter";
import { Select } from "@/packages/brand/react/controls";
import { Field } from "@/packages/brand/react/Form";
import { Input, NumberInput } from "@/packages/brand/react/inputs";
import { JOURNEY_LIMITS, WAIT_UNIT_HOURS, WAIT_UNITS, type Step, type WaitForStep, type WaitUnit } from "@/lib/journeys/definition";
import { waitForLanes } from "@/lib/journeys/words";
import type { ActivityLists } from "@/lib/scoring/activity/kinds";
import { ActivityBuilder, freshMatch } from "./ActivityBuilder";

const UNIT_WORDS: Record<WaitUnit, string> = { hours: "hours", days: "days", weeks: "weeks" };
const NO_LISTS: ActivityLists = { campaigns: [], forms: [], guides: [], surveys: [], topics: [], sites: [], sequences: [], unavailable: {} };

export function WaitForInspector({
  step,
  onChange,
  scoring,
}: {
  step: WaitForStep;
  onChange: (next: Step) => void;
  scoring: { lists: ActivityLists; thresholds: ReadonlyArray<{ id: string; name: string }> } | null | undefined;
}) {
  const lanes = waitForLanes(step);
  const maxAmount = Math.floor((JOURNEY_LIMITS.waitForDays * 24) / WAIT_UNIT_HOURS[step.within.unit]);
  const thresholds = scoring?.thresholds ?? [];
  return (
    <div className="growth-stack">
      <Segmented
        label="Wait until"
        value={step.until.kind}
        onValueChange={(v) =>
          onChange({ ...step, until: v === "score" ? { kind: "score", score_key: "main", threshold_id: thresholds.at(-1)?.id ?? "" } : { kind: "activity", match: freshMatch("page_view") } })
        }
        options={[
          { value: "activity", label: "They do something" },
          { value: "score", label: "Their score reaches" },
        ]}
      />
      {step.until.kind === "activity" ? (
        <ActivityBuilder value={step.until.match} lists={scoring?.lists ?? NO_LISTS} onChange={(match) => onChange({ ...step, until: { kind: "activity", match } })} />
      ) : (
        <Field label="Threshold" hint={thresholds.length ? "Of the live score rules. Someone already over it goes down the first lane at once." : "No score rules are published yet: publish them on People, Scores."}>
          <Select value={step.until.threshold_id} onChange={(e) => onChange({ ...step, until: { kind: "score", score_key: "main", threshold_id: e.currentTarget.value } })}>
            {thresholds.some((t) => step.until.kind === "score" && t.id === step.until.threshold_id) ? null : <option value={step.until.threshold_id}>Choose a threshold</option>}
            {thresholds.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </Select>
        </Field>
      )}
      <div className="growth-inline">
        <Field label="At most">
          <NumberInput
            value={String(step.within.amount)}
            min={1}
            max={maxAmount}
            onValueChange={(v) => onChange({ ...step, within: { ...step.within, amount: Math.min(maxAmount, Math.max(1, Math.round(Number(v)) || 1)) } })}
          />
        </Field>
        <Field label="Of">
          <Select value={step.within.unit} onChange={(e) => onChange({ ...step, within: { unit: e.currentTarget.value as WaitUnit, amount: 1 } })}>
            {WAIT_UNITS.map((u) => (
              <option key={u} value={u}>
                {UNIT_WORDS[u]}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <p className="growth-muted">
        Its lanes read &quot;{lanes.yes}&quot; and &quot;{lanes.no}&quot;. Only what they do after they reach it counts, and nothing brought in from the past.
      </p>
      <Field label="Label" optional>
        <Input value={step.label} maxLength={JOURNEY_LIMITS.label} onValueChange={(label) => onChange({ ...step, label })} />
      </Field>
    </div>
  );
}
