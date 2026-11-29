/**
 * The forms list's head, worked out from the rows it draws, so the sentence,
 * the figures and the table can never disagree (canon 10: a head sentence
 * agrees with its figures). Pure, so it is tested without a database.
 */

export interface FormRow {
  id: string;
  key: string;
  name: string;
  status: string;
  testMode: boolean;
  version: number | null;
  /** The list's count: every live response, as the rail and the API count it. */
  responses: number;
  /** Responses per week, oldest first; the last is the 7 days to now. */
  weeks: number[];
  /** The later of the last edit and the last response. */
  last: { what: "Response" | "Edited"; at: string };
  suspectedSpam: number;
  /** Unfinished responses: respondents' saved partial answers. */
  drafts: number;
  /** Submitted test-mode responses, which Responses lists while the form is in test mode. */
  testResponses: number;
  createdAt: string;
}

export interface CollectionFigures {
  total: number;
  byStatus: Record<string, number>;
  responses: number;
  lastWeek: number;
  previousWeek: number;
  respondingForms: number;
  live: { published: number; collecting: number; quiet: number };
  drafts: { total: number; top: { name: string; count: number } | null };
  needsLook: { forms: number; spam: number; testMode: number; quiet: number };
}

export function needsLook(row: FormRow): boolean {
  return row.suspectedSpam > 0 || row.testMode || (row.status === "published" && row.responses === 0);
}

export function collectionFigures(rows: readonly FormRow[]): CollectionFigures {
  const byStatus: Record<string, number> = {};
  for (const row of rows) byStatus[row.status] = (byStatus[row.status] ?? 0) + 1;
  const published = rows.filter((row) => row.status === "published");
  const quiet = published.filter((row) => row.responses === 0).length;
  const top = rows.reduce<FormRow | undefined>((best, row) => row.drafts > (best?.drafts ?? 0) ? row : best, undefined);
  return {
    total: rows.length,
    byStatus,
    responses: rows.reduce((sum, row) => sum + row.responses, 0),
    lastWeek: rows.reduce((sum, row) => sum + (row.weeks.at(-1) ?? 0), 0),
    previousWeek: rows.reduce((sum, row) => sum + (row.weeks.at(-2) ?? 0), 0),
    respondingForms: rows.filter((row) => (row.weeks.at(-1) ?? 0) > 0).length,
    live: { published: published.length, collecting: published.length - quiet, quiet },
    drafts: {
      total: rows.reduce((sum, row) => sum + row.drafts, 0),
      top: top ? { name: top.name, count: top.drafts } : null,
    },
    needsLook: {
      forms: rows.filter(needsLook).length,
      spam: rows.filter((row) => row.suspectedSpam > 0).length,
      testMode: rows.filter((row) => row.testMode).length,
      quiet,
    },
  };
}

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/** "9 forms · 6 published, 2 drafts, 1 closed · 252 responses collected". */
export function headSentence(figures: CollectionFigures): string {
  const statuses = [
    ["published", "published", "published"],
    ["draft", "draft", "drafts"],
    ["closed", "closed", "closed"],
  ].flatMap(([status, one, many]) => figures.byStatus[status!] ? [`${figures.byStatus[status!]} ${figures.byStatus[status!] === 1 ? one : many}`] : []);
  return [plural(figures.total, "form"), statuses.join(", "), `${plural(figures.responses, "response")} collected`]
    .filter(Boolean)
    .join(" · ");
}

/** "Up 45% on the 40 the week before". */
export function weekOnWeek(lastWeek: number, previousWeek: number): string {
  if (previousWeek === 0) return lastWeek === 0 ? "None the week before either" : "None the week before";
  if (lastWeek === previousWeek) return `Level with the ${previousWeek} the week before`;
  const change = Math.round(Math.abs(lastWeek - previousWeek) / previousWeek * 100);
  return `${lastWeek > previousWeek ? "Up" : "Down"} ${change}% on the ${previousWeek} the week before`;
}

/** "4 collecting, 2 with no responses yet". */
export function liveDetail(live: CollectionFigures["live"]): string {
  if (live.published === 0) return "None published yet";
  return [live.collecting && `${live.collecting} collecting`, live.quiet && `${live.quiet} with no responses yet`].filter(Boolean).join(", ");
}

/** "Suspected spam on 1, 2 in test mode, 1 published with no responses". */
export function needsLookDetail(look: CollectionFigures["needsLook"]): string {
  if (look.forms === 0) return "Nothing flagged";
  return [
    look.spam && `suspected spam on ${look.spam}`,
    look.testMode && `${look.testMode} in test mode`,
    look.quiet && `${look.quiet} published with no responses`,
  ].filter(Boolean).join(", ").replace(/^./, (first) => first.toUpperCase());
}
