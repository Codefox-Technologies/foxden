import type { PrincipalKind } from "../types";

/** Operands and API values use KEYS; stages/choices by key or id. */
export type Attr = "title" | "number" | "board" | "created_at" | "updated_at"
  | "created_by" | "updated_by" | "parent" | "archived"
  /** The record's client account: compared by account key or id; empty when it has none. */
  | "client_account";
export type Operand = { field: string } | { attr: Attr };
export type Binding = { binding: "me" | "my_teams" | "today" | "now" };
export type Scalar = string | number | boolean | null;
export type Value = Scalar | Binding;

export type CompareOp = "eq" | "neq" | "gt" | "gte" | "lt" | "lte";
export type Condition =
  | { all: Condition[] } | { any: Condition[] } | { not: Condition }
  | { op: "is_empty" | "is_not_empty"; left: Operand }
  | { op: CompareOp; left: Operand; right: Value }
  | { op: "in" | "not_in"; left: Operand; right: Value[] }
  | { op: "contains" | "not_contains"; left: Operand; right: Value }
  | { op: "contains_any" | "contains_all"; left: Operand; right: Value[] }
  | { linked: { field: string; quantifier: "any" | "all"; where: Condition } }
  | { linked: { field: string; count: { op: "eq" | "gt" | "gte" | "lt" | "lte"; value: number } } }
  | { event: "changed"; field: string }
  | { event: "changed_to" | "changed_from"; field: string; value: Value }
  /** Automations also name `external`: an inbound webhook or email. */
  | { event: "actor_is"; kinds: Array<PrincipalKind | "external"> };

export type ConditionContext = "state" | "access" | "event";

export interface SortSpec { operand: Operand; dir: "asc" | "desc" }
