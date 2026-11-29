/** The words of Charts, ChartTip and the chart helpers: LocaleProvider's
 * messages.charts. A function receives what it must place in the sentence, so
 * a translation can reorder or pluralise it. Numbers and percentages reach a
 * function already formatted in the chart's locale; a raw count comes beside
 * its text only where a plural depends on it. */
export interface ChartsMessages {
  /** The data table's first column heading. */
  category: string;
  /** The disclosure that opens a chart's data table. */
  viewDataTable: string;
  /** Announced while a chart refetches, given its label. */
  updating: (label: string) => string;
  /** What an empty chart shows; a chart's emptyMessage replaces it. */
  noReadings: string;
  /** An empty chart's spoken summary, given its label. */
  emptySummary: (label: string) => string;
  /** A count series' spoken summary: its label, how many readings, and the lowest, highest and last reading. */
  readingsSummary: (label: string, count: number, lowest: string, highest: string, last: string) => string;
  /** A line or area chart's spoken summary, given its label and each series' readingsSummary. */
  trendSummary: (label: string, series: readonly string[]) => string;
  /** The legend's accessible name. */
  chartKey: string;
  /** A sparkline's marked bar when it is today. */
  today: string;
  /** A sparkline's marked bar when it is the last reading. */
  lastReading: string;
  /** A sparkline bar in its readout, given its day number and, for the marked bar, today or lastReading. */
  dayPoint: (day: number, mark?: string) => string;
  /** A sparkline bar in the data table, as dayPoint. */
  dayRow: (day: number, mark?: string) => string;
  /** A weekly sparkline's marked bar when it is the current week. */
  thisWeek: string;
  /** A weekly sparkline bar in its readout, as dayPoint for a week. */
  weekPoint: (week: number, mark?: string) => string;
  /** A weekly sparkline bar in the data table, as dayRow for a week. */
  weekRow: (week: number, mark?: string) => string;
  current: string;
  previous: string;
  weighted: string;
  value: string;
  share: string;
  limit: string;
  count: string;
  /** A cell with no reading for that column. */
  notRecorded: string;
  /** A weighted amount beside its bar. */
  weightedAmount: (amount: string) => string;
  /** The funnel's column for each step's share of the one before. */
  shareOfPrevious: string;
  /** The funnel's column for each step's share of the first. */
  shareOfFirst: string;
  /** The funnel's column and readout row for the count lost before the next step. */
  dropToNext: string;
  /** The funnel's column for that loss as a share. */
  dropShare: string;
  /** The funnel readout's row for the share of the previous step. */
  ofPreviousLabel: string;
  /** The funnel readout's row for the share of the first step. */
  ofFirstLabel: string;
  notApplicable: string;
  finalStep: string;
  /** Spoken in a step's list of facts when it is the last. */
  finalStepSaid: string;
  /** The largest step's tag. */
  peak: string;
  /** Spoken in a step's list of facts when it is the largest. */
  peakSaid: string;
  /** A compact funnel's words beside its first rung; the startLabel prop replaces it. */
  startLabel: string;
  /** A drop-off funnel's data table column for the count that left at each step. */
  leftHere: string;
  /** A drop-off funnel's chip beside a rung, given the count that left at that step. */
  left: (count: string) => string;
  /** Spoken in a step's list of facts when more left at it than at any other. */
  mostLeftSaid: string;
  noInitialCount: string;
  /** A step's share of the previous step, given the percentage. */
  ofPrevious: (percent: string) => string;
  /** A step's share of the first step, given the percentage. */
  ofFirst: (percent: string) => string;
  /** The count lost before the next step. */
  dropToNextStep: (count: string) => string;
  /** The count lost since the previous step. */
  lostSincePrevious: (count: string) => string;
  /** A value with its share in brackets. */
  withShare: (value: string, percent: string) => string;
  /** A named reading, as in a tooltip or a list of parts. */
  reading: (label: string, value: string) => string;
  /** A funnel step's accessible name: its label and count, then its facts in order. */
  stepSaid: (label: string, value: string, facts: readonly string[]) => string;
  /** A parts bar's spoken summary, given its label and each part's label, value and share. */
  partsSummary: (label: string, parts: readonly { label: string; value: string; percent: string }[]) => string;
  /** A donut's spoken summary, given its label, the total's name and value, and each part. */
  donutSummary: (label: string, totalLabel: string, total: string, parts: readonly { label: string; value: string; percent: string }[]) => string;
  /** The net column and the net marker on diverging bars. */
  net: string;
  /** Diverging bars' spoken summary, given the label, the number of rows, the answer categories and each row's net when shown. */
  divergingSummary: (label: string, rows: number, categories: readonly string[], nets?: readonly { label: string; net: string }[]) => string;
  /** One diverging row's accessible name, given its label, each answer's share and its net when shown. */
  divergingRow: (label: string, answers: readonly { category: string; percent: string }[], net?: string) => string;
  /** A ranked row without a single ranking. */
  noRankings: string;
  /** The ranked chart's column of mean ranks. */
  meanRank: string;
  /** The word before each ranked row's mean. */
  mean: string;
  /** Ranked bars' spoken summary, given the label and each row's place, label and mean. */
  rankedSummary: (label: string, rows: readonly { place: number; label: string; mean: string }[]) => string;
  /** One ranked row's accessible name, given its label and each rank's count. */
  rankedRow: (label: string, ranks: readonly { rank: string; value: string }[]) => string;
  /** The scrolling region around a full plot. */
  plotRegion: string;
  /** A moving average's name, given its window in buckets. */
  movingAverage: (window: number) => string;
  /** A column chart's spoken summary, given its label, the number of categories, the series names and whether it is stacked. */
  barSummary: (label: string, categories: number, series: readonly string[], stacked: boolean) => string;
  /** A reading the moving average does not reach yet. */
  notAvailable: string;
  group: string;
  groupTotal: string;
  band: string;
  /** A shaded range with no label of its own. */
  shadedRange: string;
  /** The summary of a chart with too many series to draw, given its label and the number of series. */
  seriesTableSummary: (label: string, series: number) => string;
  /** Shown in place of a chart with more than five series. */
  tooManySeries: string;
  /** The present marker's label; a nowLabel prop replaces it. */
  now: string;
  /** A donut's centre label; a totalLabel prop replaces it. */
  total: string;
  /** A gauge's spoken summary, given its label, the value and limit with their unit, and the share when a limit is set. */
  gaugeSummary: (label: string, value: string, limit: string, percent?: string) => string;
  /** Under a gauge's value, given the limit with its unit. */
  ofLimit: (limit: string) => string;
  /** Under a gauge's value when no limit is set. */
  noLimit: string;
  /** A heat grid's spoken summary, given its label, its rows and columns and the highest value. */
  heatSummary: (label: string, rows: number, columns: number, highest: string) => string;
  /** The scrolling region around a heat grid. */
  heatRegion: string;
  /** A heat cell's readout title, given its row and column names. */
  heatCell: (row: string, column: string) => string;
  /** The heat grid key's lowest step, given its bounds. */
  heatLowest: (from: string, to: string) => string;
  /** The heat grid key's highest step, given its bounds. */
  heatHighest: (from: string, to: string) => string;
  /** A chart skeleton's announcement; a label prop replaces it. */
  loadingChart: string;
  /** A chart readout's accessible name, given the chart's label: how the keyboard reads it. */
  tipInstructions: (label: string) => string;
  /** The folded tail of a parts chart past its largest four. */
  other: string;
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** The English words, exactly as the library wrote them before they moved here. */
export const CHARTS_MESSAGES: ChartsMessages = {
  category: 'Category',
  viewDataTable: 'View data table',
  updating: label => `Updating ${label.toLowerCase()}…`,
  noReadings: 'No readings yet.',
  emptySummary: label => `${label}. No readings yet.`,
  readingsSummary: (label, count, lowest, highest, last) => `${label}. ${plural(count, 'reading', 'readings')}, range ${lowest} to ${highest}; last ${last}.`,
  trendSummary: (label, series) => `${label}. ${series.join(' ')}`,
  chartKey: 'Chart key',
  today: 'today',
  lastReading: 'last reading',
  dayPoint: (day, mark) => `Day ${day}${mark ? `, ${mark}` : ''}`,
  dayRow: (day, mark) => `Day ${day}${mark ? ` (${mark})` : ''}`,
  thisWeek: 'this week',
  weekPoint: (week, mark) => `Week ${week}${mark ? `, ${mark}` : ''}`,
  weekRow: (week, mark) => `Week ${week}${mark ? ` (${mark})` : ''}`,
  current: 'Current',
  previous: 'Previous',
  weighted: 'Weighted',
  value: 'Value',
  share: 'Share',
  limit: 'Limit',
  count: 'Count',
  notRecorded: 'Not recorded',
  weightedAmount: amount => `${amount} weighted`,
  shareOfPrevious: '% of previous',
  shareOfFirst: '% of first',
  dropToNext: 'Drop to next',
  dropShare: '% drop',
  ofPreviousLabel: 'Of previous',
  ofFirstLabel: 'Of first',
  notApplicable: 'Not applicable',
  finalStep: 'Final step',
  finalStepSaid: 'final step',
  peak: 'Peak',
  peakSaid: 'peak',
  startLabel: 'all',
  leftHere: 'Left here',
  left: count => `${count} left`,
  mostLeftSaid: 'most left here',
  noInitialCount: 'No initial count',
  ofPrevious: percent => `${percent} of previous`,
  ofFirst: percent => `${percent} of first`,
  dropToNextStep: count => `${count} drop to next step`,
  lostSincePrevious: count => `${count} lost since previous step`,
  withShare: (value, percent) => `${value} (${percent})`,
  reading: (label, value) => `${label}: ${value}`,
  stepSaid: (label, value, facts) => [`${label}: ${value}`, ...facts].join(', '),
  partsSummary: (label, parts) => `${label}. ${parts.map(p => `${p.label}: ${p.value}, ${p.percent}`).join('; ')}.`,
  donutSummary: (label, totalLabel, total, parts) => `${label}. ${totalLabel}: ${total}. ${parts.map(p => `${p.label}: ${p.value}, ${p.percent}`).join('; ')}.`,
  net: 'Net',
  divergingSummary: (label, rows, categories, nets) => `${label}. ${plural(rows, 'row', 'rows')} of ${categories.join(', ')}, centred on the middle answer${nets ? `; net ${nets.map(n => `${n.label} ${n.net}`).join(', ')}` : ''}.`,
  divergingRow: (label, answers, net) => `${label}: ${answers.map(a => `${a.category} ${a.percent}`).join(', ')}${net ? `; net ${net}` : ''}`,
  noRankings: 'No rankings',
  meanRank: 'Mean rank',
  mean: 'mean',
  rankedSummary: (label, rows) => `${label}. ${rows.map(row => `${row.place}, ${row.label}, mean rank ${row.mean}`).join('; ')}.`,
  rankedRow: (label, ranks) => `${label}: ${ranks.map(r => `${r.rank} ${r.value}`).join(', ')}`,
  plotRegion: 'Chart plot, scroll horizontally on small screens',
  movingAverage: window => `${window}-day average`,
  barSummary: (label, categories, series, stacked) => `${label}. ${plural(categories, 'category', 'categories')}; ${series.join(', ')}${stacked ? ', stacked' : ''}.`,
  notAvailable: 'Not available',
  group: 'Group',
  groupTotal: 'Group total',
  band: 'Band',
  shadedRange: 'Shaded range',
  seriesTableSummary: (label, series) => `${label}. ${series} series, shown in the data table.`,
  tooManySeries: 'More than five series. Split this into smaller charts to compare them visually.',
  now: 'Now',
  total: 'Total',
  gaugeSummary: (label, value, limit, percent) => `${label}. ${value} of ${limit}${percent ? `, ${percent}` : ', no limit set'}.`,
  ofLimit: limit => `of ${limit}`,
  noLimit: 'No limit set',
  heatSummary: (label, rows, columns, highest) => `${label}. ${plural(rows, 'row', 'rows')} and ${plural(columns, 'column', 'columns')}; highest ${highest}.`,
  heatRegion: 'Heat grid, scroll horizontally on small screens',
  heatCell: (row, column) => `${row}, ${column}`,
  heatLowest: (from, to) => `${from} to ${to}`,
  heatHighest: (from, to) => `Above ${from} to ${to}`,
  loadingChart: 'Loading chart',
  tipInstructions: label => `${label}. Use arrow keys to inspect values; Escape closes the readout.`,
  other: 'Other',
};
