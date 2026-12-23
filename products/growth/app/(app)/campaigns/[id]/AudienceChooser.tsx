"use client";

import { useState, useTransition } from "react";
import NextLink from "next/link";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { answerOf, refused } from "@/components/shell/answers";
import { SectionHead } from "@/packages/brand/react/Frame";
import { RadioCards } from "@/packages/brand/react/Choice";
import { Select } from "@/packages/brand/react/controls";
import { Field } from "@/packages/brand/react/Form";
import { Link } from "@/packages/brand/react/Link";
import { Alert } from "@/packages/brand/react/Notice";
import { Spinner } from "@/packages/brand/react/Spinner";
import { toast } from "@/packages/brand/react/Toaster";
import { figure } from "@/lib/audience/words";
import type { AudienceSplit } from "@/lib/campaigns/campaigns";
import { SPLIT_GROUPS } from "@/lib/campaigns/words";
import { AudienceSplitView } from "@/components/campaigns/AudienceSplitView";

type Save = (input: { topicId: string | null; audience: "topic" | "segment"; segmentId: string | null }) => Promise<ActionState & { split?: AudienceSplit }>;


export function AudienceChooser({
  id,
  topics,
  segments,
  initial,
  split: first,
  refusal: firstRefusal,
  held,
  save,
}: {
  id: string;
  topics: Array<{ id: string; name: string; rule: string }>;
  segments: Array<{ id: string; name: string; count: number }>;
  initial: { topicId: string | null; audience: "topic" | "segment"; segmentId: string | null };
  split: AudienceSplit | null;
  refusal: string | null;
  /** Who of them the frequency cap holds back if it goes now, in a sentence, or nothing. */
  held: string | null;
  save: Save;
}) {
  const [choice, setChoice] = useState(initial);
  const [split, setSplit] = useState(first);
  const [refusal, setRefusal] = useState(firstRefusal);
  const [pending, start] = useTransition();

  const change = (next: typeof choice) => {
    setChoice(next);
    start(async () => {
      const done = await answerOf(save(next));
      if (done.error) {
        setRefusal(refused(done));
        setSplit(null);
      } else {
        setRefusal(null);
        setSplit(done.split ?? null);
        toast("Saved.", { tone: "success" });
      }
    });
  };

  const topic = topics.find((t) => t.id === choice.topicId);
  return (
    <div className="growth-columns growth-audience">
      <section className="growth-emails-sec" aria-label="Who gets it">
        <SectionHead title="Who gets it" aside="The topic is who agreed to hear about it." />
          <div className="growth-stack">
            <Field label="Topic" required>
              <Select value={choice.topicId ?? ""} onChange={(e) => change({ ...choice, topicId: e.currentTarget.value || null })} search={false}>
                <option value="">Choose a topic</option>
                {topics.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </Select>
            </Field>
            <RadioCards
              legend="On the topic"
              value={choice.audience}
              onValueChange={(v) => change({ ...choice, audience: v === "segment" ? "segment" : "topic" })}
              options={[
                { value: "topic", label: "Everyone on the topic", description: topic ? `Everyone who may be mailed on ${topic.name}.` : "Everyone who may be mailed on it." },
                { value: "segment", label: "A segment of them", description: "Only the contacts of a segment, each checked against the topic." },
              ]}
            />
            {choice.audience === "segment" ? (
              <Field label="Segment" required hint={segments.length ? undefined : "There are no segments yet: make one on the Segments page."}>
                <Select value={choice.segmentId ?? ""} onChange={(e) => change({ ...choice, segmentId: e.currentTarget.value || null })}>
                  <option value="">Choose a segment</option>
                  {segments.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} ({figure(s.count)})
                    </option>
                  ))}
                </Select>
              </Field>
            ) : null}
          </div>
      </section>
      <section className="growth-emails-sec growth-audience-count" aria-label="Who will and will not" aria-busy={pending || undefined}>
        <SectionHead title="Who will and will not" aside="Counted now, from the topic, the do-not-mail list and each contact's own choices." actions={pending ? <Spinner label="Counting" /> : undefined} />
          {refusal ? (
            <Alert tone="info">{refusal}</Alert>
          ) : split ? (
            <div aria-live="polite">
              <AudienceSplitView
                groups={SPLIT_GROUPS.map((g) => ({
                  key: g.key,
                  label: g.key === "receive" && held ? "May receive it" : g.label,
                  n: split.groups[g.key],
                  link: (n: string) => (
                    <Link asChild>
                      <NextLink href={`/campaigns/${id}?group=${g.key}`} scroll={false}>{n}</NextLink>
                    </Link>
                  ),
                }))}
              />
              {held && !pending ? <p className="growth-muted">{held}</p> : null}
            </div>
          ) : null}
      </section>
    </div>
  );
}
