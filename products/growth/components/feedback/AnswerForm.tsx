"use client";

import { useState } from "react";
import { Field } from "@/packages/brand/react/Form";
import { ScoreScale } from "@/packages/brand/react/ScoreScale";
import { ScreenSubmit } from "@/packages/brand/react/ScreenField";
import { endWords } from "@/lib/design/render";
import { Checkbox, RadioGroup } from "@/packages/brand/react/Choice";
import { Input, Textarea } from "@/packages/brand/react/inputs";
import { bandOf } from "@/lib/feedback/score";
import { ANSWER_COPY, NAME_AS_COPY, SURVEY_LIMITS, TESTIMONIAL_LIMITS } from "@/lib/feedback/words";

/** The page never fills in a name. */
const NAME_CHOICES = (Object.keys(NAME_AS_COPY) as Array<keyof typeof NAME_AS_COPY>).map((value) => ({ value, label: NAME_AS_COPY[value] }));

export interface AnswerFormSurvey {
  question: string;
  lowLabel: string;
  highLabel: string;
  scaleMin: number;
  scaleMax: number;
  followUp: string;
  /** The follow-up each band is asked, switched to as a score is chosen. */
  followUps?: Record<"low" | "middle" | "high", string>;
  bands?: { lowUpTo: number; highFrom: number };
}

/**
 * It posts natively (no script needed) and carries the page's own `issued` token: the email's link alone
 * records nothing. The number pressed in the email is drawn but not chosen, and sent only as Send's own
 * value, so a mail scanner that submits the form as it stands sends no number and nothing is kept.
 */
export function AnswerForm({
  action,
  survey,
  pressed,
  issued,
  preview = false,
  quote,
}: {
  action: string;
  survey: AnswerFormSurvey;
  /** Drawn as their choice but not chosen. */
  pressed: number | null;
  /** The page's own token for this form (`issue(link, "answer", words)`). */
  issued: string;
  preview?: boolean;
  /**
   * The same box for every answerer, whatever their score, or only from `fromScore` up. `wording` is the
   * whole sentence they agree to, which is what their agreement keeps.
   */
  quote?: { wording: string; fromScore?: number | null };
}) {
  const ends = endWords(survey);
  // Until one is chosen, the one pressed in the email.
  const [score, setScore] = useState<number | null>(pressed);
  // Before a score, the survey's one follow-up.
  const followUp = score !== null && survey.followUps && survey.bands ? survey.followUps[bandOf(score, survey.bands)] : survey.followUp;
  const offered = Boolean(quote && followUp && (quote.fromScore == null || (score !== null && score >= quote.fromScore)));
  const choose = (e: { target: EventTarget }) => {
    const t = e.target as HTMLInputElement;
    if (t.name === "score") setScore(Number(t.value));
  };
  return (
    <form method="post" action={action} className="growth-signup-form" onChange={choose}>
      <input type="hidden" name="issued" value={issued} />
      <ScoreScale
        name="score"
        legend="Your score"
        legendHidden
        min={survey.scaleMin}
        max={survey.scaleMax}
        required={pressed === null}
        disabled={preview}
        marked={pressed}
        lowLabel={survey.lowLabel}
        highLabel={survey.highLabel}
        hint={ends ? `${ends.charAt(0).toUpperCase()}${ends.slice(1)}.` : undefined}
      />
      {preview ? null : <p className="growth-muted">{pressed !== null ? ANSWER_COPY.pressed(pressed) : "Nothing is kept until you press Send."}</p>}
      {followUp ? (
        <Field label={followUp} optional>
          <Textarea name="comment" maxLength={SURVEY_LIMITS.comment} showCount rows={4} autoGrow />
        </Field>
      ) : null}
      {quote && offered ? (
        <div className="growth-signup-consent">
          <Checkbox name="quote" value="on" label={quote.wording} />
          <Field label={ANSWER_COPY.quoteName} optional>
            <Input name="quoteName" maxLength={TESTIMONIAL_LIMITS.name} autoComplete="name" />
          </Field>
          <RadioGroup name="nameAs" legend="Show it as" orientation="horizontal" defaultValue="full" options={NAME_CHOICES} />
          <Field label="A line under your name" optional>
            <Input name="detail" maxLength={TESTIMONIAL_LIMITS.detail} autoComplete="organization" />
          </Field>
        </div>
      ) : null}
      {preview ? null : (
        <ScreenSubmit pendingLabel="Sending…" {...(pressed !== null ? { name: "pressed", value: String(pressed) } : {})}>
          Send
        </ScreenSubmit>
      )}
    </form>
  );
}
