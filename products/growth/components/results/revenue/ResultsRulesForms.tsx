"use client";

import { useState, useTransition } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { answerOf } from "@/components/shell/answers";
import { RadioCards } from "@/packages/brand/react/Choice";
import { Select } from "@/packages/brand/react/controls";
import { Segmented } from "@/packages/brand/react/Filter";
import { Field } from "@/packages/brand/react/Form";
import { toast } from "@/packages/brand/react/Toaster";

type InputAction = (input: Record<string, unknown>) => Promise<ActionState>;

export function ResultsRules({ lookback, model, seenBy, save }: { lookback: number; model: string; seenBy: string; save: InputAction }) {
  const [state, setState] = useState({ lookback: String(lookback), model, seenBy });
  const [pending, start] = useTransition();
  const commit = (patch: Partial<typeof state>, input: Record<string, unknown>) => {
    const was = state;
    setState({ ...state, ...patch });
    start(async () => {
      const done = await answerOf(save(input));
      if (done.error) {
        setState(was);
        toast(done.error, { tone: "danger" });
      } else toast(done.notice ?? "Saved", { tone: "success" });
    });
  };
  const lookbacks = [...new Set([90, 180, 365, 730, lookback])].sort((a, b) => a - b);
  return (
    <div className="growth-stack">
      <Field label="Lookback" hint="How long before a deal was opened its people's touches count. Every won deal is credited again.">
        <Select value={state.lookback} search={false} onChange={(e) => !pending && commit({ lookback: e.target.value }, { lookback_days: Number(e.target.value) })}>
          {lookbacks.map((d) => (
            <option key={d} value={d}>
              {d} days
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Model shown first">
        <Segmented
          label="Model shown first"
          value={state.model}
          options={[
            { value: "first", label: "First touch" },
            { value: "last", label: "Last touch" },
            { value: "linear", label: "Linear" },
          ]}
          onValueChange={(next) => commit({ model: next }, { default_model: next })}
        />
      </Field>
      <RadioCards
        legend="Who sees revenue"
        name="revenue_seen_by"
        value={state.seenBy}
        onValueChange={(next: string) => commit({ seenBy: next }, { revenue_seen_by: next })}
        options={[
          { value: "managers", label: "People who can manage it", description: "Revenue, deal names and the people on deals. Website and Emails stay open to everyone." },
          { value: "everyone", label: "Everyone who can use it", description: "Fennec's deals are read for the whole company, whatever Fennec lets each person see there." },
        ]}
      />
    </div>
  );
}
