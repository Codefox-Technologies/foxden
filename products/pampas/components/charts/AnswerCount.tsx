import { formatBytes } from "@codefox/shared/format";
import { List, ListItem } from "@/packages/brand/react/List";
import type { QuestionSeries } from "@/lib/summary/aggregate";
import { answersLine, formatCount } from "./format";
import { QuestionCard } from "./QuestionCard";

/**
 * A question with nothing to chart: one nobody has answered yet, or one whose
 * answers are personal (an email, an address, a signature) or files. The card
 * says how many answered, as the showroom's "Which email should we use?" does,
 * and lists the latest few when the page asked for them (`samples`).
 */
export function AnswerCount({ series }: { series: QuestionSeries }) {
  if (series.answered === 0) return <QuestionCard title={series.label} subtitle={"No answers yet"} />;
  const files = series.chart === "file_stats" ? series.buckets.find((bucket) => bucket.id === "files")?.count ?? 0 : null;
  const samples = series.samples ?? [];
  return (
    <QuestionCard
      title={series.label}
      aside={answersLine(series.answered)}
      footer={files !== null
        ? `${formatCount(files)} ${files === 1 ? "file" : "files"}, ${formatBytes(series.totalBytes ?? 0)} in all`
        : samples.length ? `The latest ${formatCount(samples.length)} of ${formatCount(series.answered)}` : undefined}
    >
      {samples.length ? (
        <List label={`Latest answers for ${series.label}.`} variant="striped">
          {samples.map((sample, index) => <ListItem key={`${index}-${sample}`} title={sample} wrap />)}
        </List>
      ) : null}
    </QuestionCard>
  );
}
