/**
 * What passes between a product that answers queries, the tool core and the gateway. Pure: every product loads it,
 * those without drizzle included.
 */
import type { Query } from "./parse.ts";

/** `money` is a whole number of hundredths, in the currency its `currency` field names. */
export type FieldKind = "text" | "number" | "money" | "boolean" | "date" | "datetime";

export interface FieldValue {
  value: string;
  /** What people see, when the value does not say it. */
  label?: string;
}

/** A field as an agent is told of it. */
export interface PublishedField {
  /** snake_case. A published name is a contract: a saved script holds it. An admin's own field is `custom.<key>`. */
  name: string;
  kind: FieldKind;
  /** What people call it on the screen, by which a wrong name finds it. */
  label?: string;
  note?: string;
  /** The values it takes. A comparison with any other is refused, or only remarked on when `open`. */
  values?: readonly FieldValue[];
  /** Records may hold a value that is not in `values`: a list people edit, or typed text. */
  open?: true;
  /** For money: the field that holds its currency. Amounts are never added across two. */
  currency?: string;
  /** Text an outside person may have written: an answer that holds it says so. */
  authored?: true;
}

/** `field` holds the id of a row of `to`, in the same app. The only way two types join. */
export interface QueryLink {
  field: string;
  to: string;
}

/** What a query's dates and `me()` mean. */
export interface QueryClock {
  /** IANA. A day starts at midnight here. */
  zone: string;
  /** 0 Sunday to 6 Saturday. */
  weekStart: number;
  now: Date;
  /** The id of the person asking. */
  me: string;
}

export interface TypeSummary {
  name: string;
  rowIs: string;
  /** The tools that show the same rows and text: while an owner has one switched off, a query of this type is refused. */
  tools: readonly string[];
}

export interface TypeDescription {
  name: string;
  rowIs: string;
  leavesOut?: string;
  fields: PublishedField[];
  links: QueryLink[];
  /** Links of the other types that point here. */
  linkedFrom: Array<{ type: string; field: string }>;
  example: string;
}

/** Why an answer is not all of it: the query's own limit, the most one answer holds, or its size. */
export type More = "limit" | "rows" | "size";

export interface QueryAnswer {
  columns: string[];
  /** Each row's values, in the columns' order: text, a number, true or false, null. */
  rows: unknown[][];
  /** There are more rows than these, and why they are not here. Null: these are all of them. */
  more: More | null;
  /** What the reader should know: a value nobody uses, text cut short, words from outside. */
  notes: string[];
}

/** What the tool core serves (`mcp/server.ts`); `createQueryEngine` makes one. */
export interface QueryEngine<Ctx> {
  types: readonly TypeSummary[];
  describe(ctx: Ctx, type: string): Promise<TypeDescription | null>;
  /** Runs one parsed query. Throws a `QueryError` for one it will not run. */
  run(ctx: Ctx, query: Query): Promise<QueryAnswer>;
}

/** The name a type is checked, switched off, capped and recorded under. */
export const queryName = (type: string): string => `query.${type}`;

/** Whether a rule on one of a type's `tools` stops a query: a switch-off does, that tool's own daily cap does not. */
export const carriesOver = (refusal: string | null): refusal is string => refusal !== null && refusal !== "tool_call_limit_exceeded";
