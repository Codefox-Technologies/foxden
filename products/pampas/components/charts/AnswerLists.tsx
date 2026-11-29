"use client";

/**
 * The two question kinds whose summary is words, not bars: written answers
 * and a ranking's mean rank. Both are the library's List, so every value is
 * text in reading order and there is no picture needing a table twin.
 */
import NextLink from "next/link";
import { Link } from "@/packages/brand/react/Link";
import { List, ListItem } from "@/packages/brand/react/List";
import type { QuestionSeries } from "@/lib/summary/aggregate";
import { answersLine, formatCount } from "./format";
import { QuestionCard } from "./QuestionCard";

export function TextAnswers({ series, responsesHref }: { series: QuestionSeries; responsesHref?: string }) {
  const samples = series.samples ?? [];
  return (
    <QuestionCard
      title={series.label}
      subtitle={`${answersLine(series.answered)} · the latest ${formatCount(samples.length)} shown`}
      footer={responsesHref && series.answered > samples.length
        ? <Link asChild><NextLink href={responsesHref}>Open Responses to read all {formatCount(series.answered)}</NextLink></Link>
        : undefined}
    >
      {samples.length === 0
        ? <p>No responses yet.</p>
        : (
          <List label={`Recent text answers for ${series.label}.`} variant="striped">
            {samples.map((sample, index) => <ListItem key={`${index}-${sample}`} title={sample} wrap />)}
          </List>
        )}
    </QuestionCard>
  );
}

export function MeanRank({ series }: { series: QuestionSeries }) {
  // Lower is more important; options nobody ranked go last.
  const buckets = [...series.buckets].sort((a, b) => {
    if (a.count === 0) return b.count === 0 ? a.label.localeCompare(b.label) : 1;
    if (b.count === 0) return -1;
    return a.count - b.count;
  });
  return (
    <QuestionCard title={series.label} subtitle={`${answersLine(series.answered)} · ordered by mean rank, lower is more important`}>
      {series.answered === 0
        ? <p>No responses yet.</p>
        : (
          <List label={`Mean rank for ${series.label}; lower ranks are better.`} variant="striped">
            {buckets.map((bucket) => (
              <ListItem key={bucket.id} title={bucket.label} meta={bucket.count === 0 ? "Not ranked" : `Mean rank ${formatCount(bucket.count)}`} />
            ))}
          </List>
        )}
    </QuestionCard>
  );
}
