/** What `foxden schema` prints, in as few words as an agent needs to write a query that works the first time. */
import type { FieldKind, TypeDescription } from "./contract.ts";
import { fold } from "./names.ts";

const KINDS: Array<[FieldKind, string]> = [
  ["text", "text"],
  ["number", "number"],
  ["money", "money, in hundredths"],
  ["boolean", "true or false"],
  ["date", "date"],
  ["datetime", "time"],
];
/** A longer list of values shows three: a comparison with one the field never holds names the nearest. */
const VALUES_SHOWN = 20;

/** Printed once, after the list of types. */
export const QUERY_LANGUAGE = `One read-only select over one app: foxden sql "select ... from <app>.<type> x ...". It prints one JSON row per line.
Takes: join and left join along a link (on t.deal_id = d.id), where, and/or/not, = <> < > in like ilike between is null, [not] exists (select 1 from ... where <link>),
count, count(distinct x), sum, avg, min, max, each with filter (where ...); group by, having, order by, limit (200, at most 1000), offset.
Dates, on the business clock: today(), days_ago(7), week_start(-1), month_start(-1), now(); day(x), week(x), month(x) to group by. '2026-12-31' means the whole day. me() is you.
Not taken: *, arithmetic, case, with, union, window functions: use jq, or two queries.`;

const said = (value: string, label?: string) => (label && fold(label.replace(/[^\p{L}\p{N}]/gu, "")) !== fold(value.replace(/[^\p{L}\p{N}]/gu, "")) ? `${value} "${label}"` : value);

export function schemaText(app: string, type: TypeDescription): string {
  const field = (f: TypeDescription["fields"][number]) => {
    const all = f.values ?? [];
    const values = all.length > VALUES_SHOWN ? `${all.slice(0, 3).map((v) => v.value).join("|")}|... ${all.length} values` : all.map((v) => said(v.value, v.label)).join("|");
    return `${f.name}${values ? ` (${values})` : ""}${f.currency ? ` (its currency: ${f.currency})` : ""}`;
  };
  const lines = [
    `${app}.${type.name}: ${type.rowIs}.${type.leavesOut ? ` Left out: ${type.leavesOut}.` : ""}`,
    ...KINDS.flatMap(([kind, word]) => {
      const of = type.fields.filter((f) => f.kind === kind);
      return of.length ? [`${word}: ${of.map(field).join(", ")}`] : [];
    }),
    ...type.fields.filter((f) => f.note).map((f) => `- ${f.name}: ${f.note}`),
  ];
  if (type.links.length) lines.push(`links: ${type.links.map((l) => `${l.field} = ${app}.${l.to}.id`).join(", ")}`);
  if (type.linkedFrom.length) lines.push(`linked from: ${type.linkedFrom.map((l) => `${app}.${l.type}.${l.field}`).join(", ")}`);
  lines.push(`example: ${type.example}`);
  return lines.join("\n");
}
