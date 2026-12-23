import { z } from "zod/v3";
import { ReportError } from "./errors";
import type { CurrencyTotal } from "./service";

/**
 * Pure zod and no database, so a builder can check a query before it is saved. Which fields a record type
 * has is the catalogue's (`data-model/catalog.ts`), and the engine checks it (`aggregate.ts`).
 */

/** Must equal `OBJECT_KEYS` in the catalogue, which this cannot import because it loads the schema. */
export const REPORT_OBJECTS = ["lead", "contact", "company", "deal", "task", "call", "activity", "meeting", "touch", "partner", "partner_lead"] as const;

/**
 * The one list for every period menu, so a name means the same stretch on every screen (`periodWindow`).
 * Midnights on the business clock; quarters and years follow the financial year.
 */
export const PERIOD_PRESETS = [
  "today",
  "this_week",
  "last_week",
  "this_month",
  "last_month",
  "this_quarter",
  "last_quarter",
  "this_year",
  "last_year",
  "last_7_days",
  "last_30_days",
  "last_90_days",
  "last_365_days",
] as const;
export type PeriodPreset = (typeof PERIOD_PRESETS)[number];

export const DATE_PRESETS = [...PERIOD_PRESETS, "all_time"] as const;
export const BUCKETS = ["day", "week", "month", "quarter", "year"] as const;
export type Bucket = (typeof BUCKETS)[number];

/** natural: a stage's order or a fixed list's own order. */
const SORTS = ["value_desc", "value_asc", "label_asc", "natural"] as const;

const ONE_VALUE = ["is", "is_not", "gt", "gte", "lt", "lte"] as const;
const MANY_VALUES = ["is_any_of", "is_none_of"] as const;
const NO_VALUE = ["is_empty", "is_not_empty"] as const;

const field = z.string().trim().min(1).max(64);
/** A day the calendar has: "2026-02-30" would otherwise roll into March. */
export const reportDay = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "send a date as YYYY-MM-DD")
  .refine((value) => {
    const [y, m, d] = value.split("-").map(Number) as [number, number, number];
    const date = new Date(Date.UTC(y, m - 1, d));
    return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
  }, "that date is not on the calendar")
  // The day after 9999-12-31 has a five-digit year, which the period maths cannot write back.
  .refine((value) => Number(value.slice(0, 4)) < 9999, "send a year before 9999; for no end, filter with gte instead");
const scalar = z.union([z.string().max(200), z.number().finite(), z.boolean()]);

const filter = z.discriminatedUnion("op", [
  z.object({ field, op: z.enum(ONE_VALUE), value: scalar }).strict(),
  z.object({ field, op: z.enum(MANY_VALUES), value: z.array(scalar).min(1).max(50) }).strict(),
  z.object({ field, op: z.enum(NO_VALUE) }).strict(),
  z.object({ field, op: z.literal("between"), value: z.tuple([scalar, scalar]) }).strict(),
  z.object({ field, op: z.literal("contains"), value: z.string().trim().min(1).max(100) }).strict(),
]);
export type ReportFilter = z.infer<typeof filter>;

/**
 * Of the records counted, the share that match every condition in `match`, as a percentage. Groups and a
 * series each get their own.
 */
const MAX_RATE_CONDITIONS = 5;

const measure = z.discriminatedUnion("fn", [
  z.object({ fn: z.literal("count") }).strict(),
  /** How many different values of a field the records hold. Any field the report can group by. */
  z.object({ fn: z.literal("distinct"), field }).strict(),
  z.object({ fn: z.literal("rate"), match: z.array(filter).min(1).max(MAX_RATE_CONDITIONS) }).strict(),
  z
    .object({
      fn: z.enum(["sum", "avg", "min", "max"]),
      field,
      /** Money only. A metric without one answers every currency apart. */
      currency: z
        .string()
        .regex(/^[A-Za-z]{3}$/, "send a three-letter currency code")
        .transform((code) => code.toUpperCase())
        .optional(),
    })
    .strict(),
]);

const dateRange = z
  .object({
    field,
    preset: z.enum(DATE_PRESETS).optional(),
    from: reportDay.optional(),
    to: reportDay.optional(),
    /** Stop at this moment rather than at the end of the last day. A date-only field is whole days either way. */
    toNow: z.boolean().optional(),
  })
  .strict()
  .superRefine((range, ctx) => {
    const between = range.from !== undefined || range.to !== undefined;
    if (range.preset ? between : !(range.from && range.to)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [range.preset ? "from" : "preset"],
        message: "send a preset, or from and to (YYYY-MM-DD, both days counted), not both",
      });
    } else if (range.from && range.to && range.from > range.to) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["to"], message: `${range.to} is before ${range.from}` });
    }
  });

export const reportQuerySchema = z
  .object({
    object: z.enum(REPORT_OBJECTS),
    measure: measure.default({ fn: "count" }),
    /** A field, or a date field with a bucket for a series over time. */
    groupBy: z.object({ field, bucket: z.enum(BUCKETS).optional() }).strict().optional(),
    /** Counts and sums only. */
    splitBy: z.object({ field }).strict().optional(),
    dateRange: dateRange.optional(),
    /** All of them must hold. */
    filters: z.array(filter).max(10).optional(),
    /**
     * "anyone" (the default), "me", a user id, or a few of "me" and user ids together, on the types that have
     * an owner.
     */
    owner: z.union([z.string().trim().min(1).max(64), z.array(z.string().trim().min(1).max(64)).min(1).max(30)]).optional(),
    /** Which person field `owner` reads (an email's sentBy); the record type's owner without it. */
    ownerField: field.optional(),
    /** A slug or id. Stages are a pipeline's own, so a stage needs one. */
    pipeline: z.string().trim().min(1).max(80).optional(),
    /** Default 10; the rest fold into "Other". */
    limit: z.number().int().min(1).max(50).optional(),
    sort: z.enum(SORTS).optional(),
  })
  .strict();

export type ReportQuery = z.infer<typeof reportQuerySchema>;
export type ReportQueryInput = z.input<typeof reportQuerySchema>;

/**
 * A group's `key` (null for None), the folded `other`, a series point's `bucket`, or none of them for
 * every record counted.
 */
const reportRecordsSchema = z
  .object({
    key: z.string().max(200).nullable().optional(),
    other: z.literal(true).optional(),
    bucket: reportDay.optional(),
    limit: z.number().int().min(1).max(200).optional(),
    offset: z.number().int().min(0).max(1_000_000).optional(),
    /** A date or number field, latest or highest first; newest first without it. */
    orderBy: field.optional(),
  })
  .strict()
  .superRefine((pick, ctx) => {
    if ([pick.key !== undefined, pick.other !== undefined, pick.bucket !== undefined].filter(Boolean).length > 1) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "name one number: key, other or bucket" });
    }
  });
type ReportRecordsRequest = z.infer<typeof reportRecordsSchema>;

/** Up to three, as `path: message`. */
function parsed<T extends z.ZodTypeAny>(schema: T, input: unknown, root: string): z.output<T> {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  const issues = result.error.issues.slice(0, 3).map((issue) => {
    const path = issue.path.join(".");
    return `${path ? (root ? `${root}.${path}` : path) : root || "query"}: ${issue.message}`;
  });
  throw new ReportError(issues.join("; "));
}

export function parseReportQuery(input: unknown): ReportQuery {
  return parsed(reportQuerySchema, input, "");
}

export function parseReportRecords(input: unknown): ReportRecordsRequest {
  return parsed(reportRecordsSchema, input, "records");
}

/** For money, `value` is in major units for a chart's scale only; `valueCentimes` is the figure. */
export interface ReportValue {
  value: number;
  valueCentimes?: string;
}

export interface ReportRow extends ReportValue {
  /** As the records hold it (a slug, an id, a code); null for None. */
  key: string | null;
  label: string;
  /** Only where a list can show exactly these records. */
  href?: string;
  /** In the order of the result's `splits`. */
  parts?: ReportValue[];
}

/** `other` is the rest of its values folded together. */
export interface ReportSplit {
  key: string | null;
  label: string;
  other?: true;
}

export interface ReportPoint extends ReportValue {
  /** The bucket's first day, YYYY-MM-DD on the business calendar. */
  bucket: string;
  label: string;
}

export type ReportResult =
  | {
      kind: "metric";
      /** Null for money in more than one currency: `money` holds each apart. */
      value: number | null;
      currency?: string;
      money?: CurrencyTotal[];
    }
  | {
      kind: "groups";
      currency?: string;
      rows: ReportRow[];
      other?: ReportValue & { parts?: ReportValue[] };
      /** The largest first, the rest folded into one. */
      splits?: ReportSplit[];
      /** Such as: a multi-select counts a record once in each value it holds. */
      note?: string;
    }
  | { kind: "series"; currency?: string; bucket: Bucket; points: ReportPoint[] };

/** For a count, `total` is the number the report shows. */
export interface ReportRecords {
  total: number;
  /** `value` is the orderBy field's, as text to show. */
  rows: Array<{ id: string; label: string; href?: string; value?: string }>;
}
