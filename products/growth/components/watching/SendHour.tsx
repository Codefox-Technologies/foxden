"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { answerOf } from "@/components/shell/answers";
import { RadioCards } from "@/packages/brand/react/Choice";
import { Select } from "@/packages/brand/react/controls";
import { Field } from "@/packages/brand/react/Form";
import { SectionHead } from "@/packages/brand/react/Frame";
import { toast } from "@/packages/brand/react/Toaster";
import { SEND_HOUR_COPY } from "@/lib/campaigns/words";

type Timing = "at_once" | "person_hour";

/**
 * Saved on the draft as it is chosen: it is part of what is released, so the Send button's fingerprint
 * follows it. Not offered beside a test of versions.
 */
export function SendHour({ timing, windowHours, withTest, audienceHour, save }: {
  timing: Timing;
  windowHours: number;
  withTest: boolean;
  /** "10:00 UTC", or null when nobody has opened anything. */
  audienceHour: string | null;
  save: (timing: Timing, windowHours: number) => Promise<ActionState>;
}) {
  const router = useRouter();
  const [value, setValue] = useState<Timing>(timing);
  const [hours, setHours] = useState(windowHours);
  const [pending, start] = useTransition();
  const put = (t: Timing, h: number) =>
    start(async () => {
      const done = await answerOf(save(t, h));
      if (done.error) {
        toast(done.error, { tone: "danger" });
        setValue(timing);
        setHours(windowHours);
      } else {
        toast("Saved.", { tone: "success" });
        router.refresh();
      }
    });
  return (
    <section className="growth-emails-sec" aria-label={SEND_HOUR_COPY.legend}>
      <SectionHead title={SEND_HOUR_COPY.legend} />
      <div className="growth-stack">
        <RadioCards
          aria-label={SEND_HOUR_COPY.legend}
          value={value}
          readOnly={pending}
          onValueChange={(v) => {
            const next = v === "person_hour" ? "person_hour" : "at_once";
            setValue(next);
            put(next, hours);
          }}
          options={[
            { value: "at_once", label: SEND_HOUR_COPY.atOnce, description: SEND_HOUR_COPY.atOnceHint },
            { value: "person_hour", label: SEND_HOUR_COPY.personHour, description: withTest ? SEND_HOUR_COPY.withTest : SEND_HOUR_COPY.personHourHint, disabled: withTest && value !== "person_hour" },
          ]}
        />
        {value === "person_hour" ? (
          <>
            <Field label={SEND_HOUR_COPY.window}>
              <Select
                value={String(hours)}
                onChange={(e) => {
                  if (pending) return;
                  const h = Number(e.currentTarget.value);
                  setHours(h);
                  put(value, h);
                }}
              >
                {[6, 12, 24].map((h) => (
                  <option key={h} value={h}>{`${h} hours of its release`}</option>
                ))}
              </Select>
            </Field>
            <p className="growth-muted">
              {audienceHour ? `${SEND_HOUR_COPY.fewOpens} Your audience opens most around ${audienceHour}.` : SEND_HOUR_COPY.noOpens} {SEND_HOUR_COPY.honesty}
            </p>
          </>
        ) : null}
      </div>
    </section>
  );
}
