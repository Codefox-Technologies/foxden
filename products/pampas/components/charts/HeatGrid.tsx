"use client";

import { HeatGrid as BrandHeatGrid } from "@/packages/brand/react/Charts";
import { ChartFrame } from "@/packages/brand/react/ChartFrame";
import type { QuestionSeries } from "@/lib/summary/aggregate";
import { answersLine, formatCount } from "./format";
import { QuestionCard } from "./QuestionCard";

interface Cell {
  id: string;
  row: string;
  column: string;
  count: number;
}

function cellsFor(series: QuestionSeries): Cell[] {
  // Matrix buckets carry the structured pair — labels are never re-split.
  return series.buckets.map((bucket) => ({
    id: bucket.id,
    row: bucket.row ?? bucket.label,
    column: bucket.column ?? bucket.id,
    count: bucket.count,
  }));
}

export function HeatGrid({ series }: { series: QuestionSeries }) {
  const cells = series.answered === 0 ? [] : cellsFor(series);
  const rows = [...new Set(cells.map((cell) => cell.row))];
  const columns = [...new Set(cells.map((cell) => cell.column))];
  const counts = new Map(cells.map((cell) => [JSON.stringify([cell.row, cell.column]), cell.count]));

  return (
    <QuestionCard title={series.label} subtitle={`${answersLine(series.answered)} · a count for each row and answer`}>
      <ChartFrame height={32 + Math.max(1, rows.length) * 40}>
        {(width) => (
          <BrandHeatGrid
            label={`Heat grid showing ${series.label}`}
            columns={columns}
            rows={rows.map((row) => ({ label: row, values: columns.map((column) => counts.get(JSON.stringify([row, column])) ?? 0) }))}
            width={width}
            format={formatCount}
            tableView="hidden"
            emptyMessage="No responses yet."
          />
        )}
      </ChartFrame>
    </QuestionCard>
  );
}
